const { Prisma } = require('@prisma/client');
const { makePlan, branchForProvince } = require('./hub-setup-plan.cjs');
const MODEL_NAMES = new Set(['Region','Branch','Location','Customer','CustomerBranch','CustomerUser','Employee','EmployeeLeave','VehicleUnavailability','Vehicle','VehicleType','Driver','DriverShift','Order','OrderStop','OrderItem','Package','PackageEvent','Allocation','StopTask','Trip','TripStop','DriverAssignment','ResourceReservation','DeliveryCapacityHold','User','UserRoleScope','UserLocationScope','AccessRole','Permission','RolePermission','AuthSession','ProcessedCommand','AuditLog','OrderEvent','WarehouseReceipt','WarehouseReceiptItem','WarehouseServiceRoute','OptimizationJob','TransferShipment']);
const models = Prisma.dmmf.datamodel.models.filter(m => MODEL_NAMES.has(m.name));
if (models.length !== MODEL_NAMES.size) throw new Error('Regenerate Prisma Client from the current schema.');
async function catalog(db) {
  const rows = await db.$queryRaw`SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public'`;
  const map = new Map();
  for (const row of rows) { if (!map.has(row.table_name)) map.set(row.table_name,new Set()); map.get(row.table_name).add(row.column_name); }
  const missingTables = [], missingColumns = {};
  for (const m of models) {
    const table = m.dbName ?? m.name, found = map.get(table);
    if (!found) { missingTables.push(table); continue; }
    const missing = m.fields.filter(f => f.kind !== 'object' && !found.has(f.dbName ?? f.name)).map(f => f.dbName ?? f.name);
    if (missing.length) missingColumns[table] = missing;
  }
  return { map, missingTables, missingColumns };
}
async function state(db, schema) {
  if (Object.keys(schema.missingColumns).length || schema.missingTables.some(t => !['customer_branches','driver_shifts'].includes(t))) {
    throw Object.assign(new Error('SCHEMA_REVIEW_REQUIRED'), { report: { missingTables:schema.missingTables, missingColumns:schema.missingColumns } });
  }
  const branches = await db.branch.findMany({ orderBy:{id:'asc'}, select:{id:true,code:true,active:true,regionId:true,updatedAt:true} });
  const regions = await db.region.findMany({orderBy:{id:'asc'},select:{id:true,code:true,active:true}});
  const warehouses = await db.location.findMany({where:{type:'CENTRAL_WAREHOUSE'},orderBy:{id:'asc'},select:{id:true,code:true,active:true,provinceCode:true,managingBranchId:true,updatedAt:true,address:true,latitude:true,longitude:true}});
  const vehicles = await db.vehicle.findMany({orderBy:{id:'asc'},select:{id:true,homeBranchId:true,homeDepotLocationId:true,status:true,updatedAt:true}});
  const drivers = await db.driver.findMany({orderBy:{id:'asc'},select:{id:true,homeBranchId:true,employeeId:true,status:true,updatedAt:true}});
  const skeleton = {branches,regions,warehouses,vehicles,drivers,orders:[],guards:{},schema:{missingTables:schema.missingTables,missingColumns:schema.missingColumns}};
  const initial = makePlan(skeleton), movingIds = initial.warehouseMoves.map(w=>w.id), vehicleIds=initial.vehicleMoves.map(v=>v.id), driverIds=initial.driverMoves.map(d=>d.id);
  const retiring = initial.retiringId ? [initial.retiringId] : [];
  const conditions = [{branchId:{in:retiring}},{stops:{some:{type:'PICKUP',locationId:{in:movingIds}}}}];
  const rawOrders = await db.order.findMany({where:{status:{notIn:['COMPLETED','CANCELLED']},OR:conditions},orderBy:{id:'asc'},select:{
    id:true,branchId:true,customerId:true,status:true,version:true,updatedAt:true,stops:{select:{type:true,locationId:true},orderBy:{sequence:'asc'}},
    items:{select:{allocations:{select:{id:true}}}},StopTask:{select:{id:true}},
    packages:{select:{status:true,currentTripId:true,deliveryResults:{select:{id:true}},warehouseReceiptItems:{select:{id:true}},events:{where:{eventType:{not:'PACKED'}},select:{id:true}}}},
  }});
  const orders=rawOrders.map(({items,StopTask,packages,...o})=>({...o,hasAllocation:items.some(i=>i.allocations.length),hasTask:StopTask.length>0,
    // Legacy pickup_results requires an allocation and task by FK and consistency trigger.
    // The allocation/task guards above already block those orders, including released history.
    hasPhysicalEvidence:packages.some(p=>p.currentTripId||['LOADED','DELIVERED','DAMAGED'].includes(p.status)||p.deliveryResults.length||p.warehouseReceiptItems.length||p.events.length)}));
  const orderIds=orders.map(o=>o.id);
  const [activeTrips,liveReservations,liveHolds,stock,scopes,legacyScopes,users,otherLocations,jobs,transfers] = await Promise.all([
    db.trip.count({where:{status:{notIn:['COMPLETED','CANCELLED']},OR:[{managingBranchId:{in:retiring}},{vehicleId:{in:vehicleIds}},{assignments:{some:{driverId:{in:driverIds}}}},{stops:{some:{locationId:{in:movingIds}}}}]}}),
    db.resourceReservation.count({where:{status:{in:['HELD','ACTIVE']},OR:[{vehicleId:{in:vehicleIds}},{driverId:{in:driverIds}}]}}),
    db.deliveryCapacityHold.count({where:{status:{in:['HELD','ACTIVE']},OR:[{vehicleId:{in:vehicleIds}},{driverId:{in:driverIds}},{orderIds:{hasSome:orderIds}}]}}),
    db.package.count({where:{currentLocationId:{in:movingIds}}}),
    db.userRoleScope.count({where:{active:true,OR:[{branchId:{in:retiring}},{locationId:{in:movingIds}}]}}),
    db.userLocationScope.count({where:{active:true,OR:[{branchId:{in:retiring}},{locationId:{in:movingIds}}]}}),
    db.user.count({where:{branchId:{in:retiring}}}),
    db.location.count({where:{managingBranchId:{in:retiring},type:{not:'CENTRAL_WAREHOUSE'},active:true}}),
    db.optimizationJob.count({where:{status:{in:['PENDING','RUNNING','RETRYING','CANCEL_REQUESTED']}}}),
    db.transferShipment.count({where:{status:{in:['IN_TRANSIT','SHIPPED']},OR:[{sourceLocationId:{in:movingIds}},{destinationPickupPointId:{in:movingIds}}]}}),
  ]);
  const employees=await db.employee.findMany({where:{branchId:{in:retiring},employmentStatus:{not:'TERMINATED'}},orderBy:{id:'asc'},select:{id:true,branchId:true,version:true,updatedAt:true}});
  const mismatchedEmployees=await db.employee.count({where:{driverProfile:{id:{in:driverIds}},branchId:{notIn:retiring}}});
  return {...skeleton,orders,employees,guards:{ACTIVE_TRIPS:activeTrips,LIVE_RESERVATIONS:liveReservations,LIVE_DELIVERY_HOLDS:liveHolds,STOCK_AT_MOVING_WAREHOUSE:stock,
    ACTIVE_ROLE_SCOPES_NEED_REVIEW:scopes,ACTIVE_LEGACY_SCOPES_NEED_REVIEW:legacyScopes,USER_HOME_BRANCH_NEEDS_REVIEW:users,OTHER_ACTIVE_NTR_LOCATIONS:otherLocations,
    ACTIVE_OPTIMIZATION_JOBS:jobs,IN_TRANSIT_TRANSFERS:transfers,DRIVER_EMPLOYEE_BRANCH_MISMATCH:mismatchedEmployees}};
}
async function lockTables(tx, schema) {
  const tables = models.map(m=>m.dbName??m.name).filter(name=>schema.map.has(name)).sort();
  await tx.$executeRawUnsafe('LOCK TABLE '+tables.map(t=>'public."'+t.replaceAll('"','""')+'"').join(',')+' IN SHARE ROW EXCLUSIVE MODE');
}
async function verify(db) {
  const branches=await db.branch.findMany({where:{active:true},select:{id:true,code:true,region:{select:{code:true}}},orderBy:{code:'asc'}});
  const warehouses=await db.location.findMany({where:{type:'CENTRAL_WAREHOUSE'},select:{id:true,code:true,provinceCode:true,managingBranch:{select:{code:true,active:true}}}});
  const invalid=warehouses.filter(w=>!w.managingBranch?.active||w.managingBranch.code!==branchForProvince(w.provinceCode));
  const expected={'BRANCH-HAN':'NORTH','BRANCH-DAD':'CENTRAL','BRANCH-SGN':'SOUTH'};
  if(branches.length!==3||branches.some(b=>b.region?.code!==expected[b.code])||invalid.length) throw new Error('POSTCHECK_THREE_BRANCHES_OR_WAREHOUSE_OWNERSHIP_FAILED');
  return {activeBranches:branches.map(b=>({code:b.code,region:b.region?.code})),warehousesChecked:warehouses.length,invalidWarehouses:invalid.length};
}
module.exports={catalog,state,lockTables,verify};
