// Fixtures explicitly requested for the thesis demo. Never attach these shifts/positions to real resources.
async function seedDemo(db, actorId, date) {
  let demoStage='DEMO_VEHICLE_TYPE';
  try {
  const start = new Date(date+'T00:00:00+07:00'), end = new Date(start.getTime()+48*3600000);
  const joinedOn = new Date(date+'T00:00:00Z');
  const expiry = new Date(joinedOn.getTime()+730*86400000);
  const type=await db.vehicleType.upsert({where:{code:'DEMO-HUB-TYPE'},update:{},create:{code:'DEMO-HUB-TYPE',name:'[DEMO] Xe thử liên kho 5 tấn',payloadCapacityKg:5000,volumeCapacityM3:34.56,
    lengthCm:600,widthCm:240,heightCm:240,rearDoorWidthMm:2200,rearDoorHeightMm:2200,fuelConsumptionLitersPer100Km:'14',fixedOperatingCostPerTrip:'100000',loadFuelSurchargePercentAtFullPayload:'0',requiredLicenseCategory:'C'}});
  if(!type.name.startsWith('[DEMO]'))throw new Error('DEMO_TYPE_CODE_COLLISION');
  const output=[];
  for(const [tag,branchCode,depotCode] of [['HAN','BRANCH-HAN','WH-HN-01'],['DAD','BRANCH-DAD','WH-DAD-01'],['SGN','BRANCH-SGN','WH-SGN-01']]) {
    demoStage='DEMO_DEPOT_'+tag;
    const branch=await db.branch.findUniqueOrThrow({where:{code:branchCode}});
    const depot=await db.location.findUniqueOrThrow({where:{code:depotCode}});
    if(!branch.active||!depot.active||depot.managingBranchId!==branch.id)throw new Error('DEMO_DEPOT_BRANCH_MISMATCH');
    demoStage='DEMO_EMPLOYEE_'+tag;
    const employee=await db.employee.upsert({where:{employeeCode:'DEMO-HUB-'+tag},update:{},create:{employeeCode:'DEMO-HUB-'+tag,branchId:branch.id,fullName:'[DEMO] Tài xế '+tag,
      phone:'0000000000',citizenId:'DEMO-HUB-'+tag,joinedOn,baseSalary:'10000000',departmentName:'DEMO-HUB-FIXTURE'}});
    if(employee.departmentName!=='DEMO-HUB-FIXTURE'||employee.branchId!==branch.id)throw new Error('DEMO_EMPLOYEE_CODE_COLLISION');
    demoStage='DEMO_DRIVER_'+tag;
    const driver=await db.driver.upsert({where:{employeeId:employee.id},update:{},create:{employeeId:employee.id,homeBranchId:branch.id,fullName:employee.fullName,phone:employee.phone,
      citizenId:employee.citizenId,licenseNumber:'DEMO-HUB-LICENSE-'+tag,licenseClass:'C',licenseExpiry:expiry,status:'AVAILABLE',fixedSalaryMonthly:'10000000',tripBasePay:'100000',perKmPay:'1000'}});
    if(!driver.fullName.startsWith('[DEMO]')||driver.homeBranchId!==branch.id)throw new Error('DEMO_DRIVER_IDENTITY_COLLISION');
    demoStage='DEMO_VEHICLE_'+tag;
    const vehicle=await db.vehicle.upsert({where:{plateNumber:'DEMOHUB'+tag},update:{},create:{plateNumber:'DEMOHUB'+tag,model:'[DEMO] Fixture liên kho '+tag,vehicleTypeId:type.id,
      homeBranchId:branch.id,homeDepotLocationId:depot.id,status:'AVAILABLE',currentLatitude:depot.latitude,currentLongitude:depot.longitude,lastLocationAt:start}});
    if(!vehicle.model.startsWith('[DEMO]')||vehicle.homeBranchId!==branch.id||vehicle.homeDepotLocationId!==depot.id)throw new Error('DEMO_VEHICLE_IDENTITY_COLLISION');
    // A 48-hour availability fixture is not permission for 48 hours of continuous driving.
    // Routing must still apply its unchanged driving/rest policies and validate the result.
    const reason='[DEMO ONLY] HUB '+date+'; simulated availability, not legal driving approval';
    demoStage='DEMO_SHIFT_'+tag;
    let shift=await db.driverShift.findFirst({where:{driverId:driver.id,reason}});
    if(!shift)shift=await db.driverShift.create({data:{driverId:driver.id,startsAt:start,endsAt:end,readyAt:start,readyAddress:'[DEMO] '+depot.address,
      readyLatitude:depot.latitude,readyLongitude:depot.longitude,recordedById:actorId,reason}});
    if(shift.status!=='ACTIVE'||shift.startsAt.getTime()!==start.getTime()||shift.endsAt.getTime()!==end.getTime())throw new Error('DEMO_SHIFT_CHANGED_REVIEW_REQUIRED');
    output.push({branch:branchCode,employeeCode:employee.employeeCode,driverId:driver.id,vehicleId:vehicle.id,depotCode,shiftId:shift.id,shiftStartsAt:start.toISOString(),shiftEndsAt:end.toISOString()});
  }
  demoStage='DEMO_CUSTOMER';
  const customer=await db.customer.upsert({where:{code:'DEMO-HUB-CUSTOMER'},update:{},create:{code:'DEMO-HUB-CUSTOMER',name:'[DEMO] Shop thử nghiệm liên kho',phone:'DEMO-NO-CONTACT'}});
  if(!customer.name.startsWith('[DEMO]'))throw new Error('DEMO_CUSTOMER_CODE_COLLISION');
  demoStage='DEMO_CUSTOMER_BRANCHES';
  for(const branch of await db.branch.findMany({where:{code:{in:['BRANCH-HAN','BRANCH-DAD','BRANCH-SGN']},active:true}})) {
    await db.customerBranch.upsert({where:{customerId_branchId:{customerId:customer.id,branchId:branch.id}},update:{},create:{customerId:customer.id,branchId:branch.id}});
  }
  demoStage='DEMO_PILOT_ROUTES';
  const source=await db.location.findUniqueOrThrow({where:{code:'WH-SGN-01'}}),destination=await db.location.findUniqueOrThrow({where:{code:'WH-LDG-01'}});
  for(const [a,b] of [[source,destination],[destination,source]]) {
    const current=new Date();
    if(!a.active||!b.active)throw new Error('PILOT_WAREHOUSE_INACTIVE');
    if(!await db.warehouseServiceRoute.findFirst({where:{sourceLocationId:a.id,destinationLocationId:b.id,active:true,effectiveFrom:{lte:current},OR:[{effectiveTo:null},{effectiveTo:{gt:current}}]}})) {
      await db.warehouseServiceRoute.create({data:{sourceLocationId:a.id,destinationLocationId:b.id,effectiveFrom:current}});
    }
  }
  return {demoOnly:true,customerId:customer.id,resources:output,pilot:{sourceId:source.id,destinationId:destination.id},fixtureDate:date};
  } catch(error) { error.stage=demoStage; throw error; }
}
module.exports={seedDemo};
