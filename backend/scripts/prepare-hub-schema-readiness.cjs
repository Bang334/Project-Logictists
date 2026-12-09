const fs = require('node:fs');
const path = require('node:path');
const { Prisma } = require('@prisma/client');

// Only the backend's hub workflow and its direct dependencies; not a full ERP schema audit.
const names = new Set(['Branch','Region','Location','WarehouseServiceRoute','WarehouseReceipt','WarehouseReceiptItem',
  'Customer','CustomerBranch','CustomerContact','CustomerUser','Order','OrderItem','OrderStop','OrderEvent','OrderCharge',
  'Package','PackageEvent','Vehicle','VehicleType','Driver','DriverShift','DriverAssignment','Trip','TripStop','StopTask',
  'Allocation','ResourceReservation','LoadPlan','LoadPlanStep','LoadPlacement','OptimizationJob','User','AccessRole',
  'Permission','RolePermission','UserRoleScope','AuthSession','ProcessedCommand','OutboxEvent','AuditLog']);
const models = Prisma.dmmf.datamodel.models.filter(m => names.has(m.name));
if (models.length !== names.size) throw new Error('Generate Prisma client from the current schema before building the readiness query.');
const literal = value => "'" + value.replaceAll("'", "''") + "'";
const rows = models.flatMap(model => model.fields.filter(field => field.kind !== 'object').map(field =>
  `(${literal(model.dbName ?? model.name)},${literal(field.dbName ?? field.name)})`));
const sql = `-- Read-only check generated from Prisma client: table/column presence only, not proof of FK/CHECK or business readiness.
WITH expected(table_name,column_name) AS (VALUES
${rows.join(',\n')}
), missing_tables AS (
 SELECT DISTINCT e.table_name FROM expected e WHERE NOT EXISTS (SELECT 1 FROM information_schema.tables t WHERE t.table_schema='public' AND t.table_name=e.table_name AND t.table_type='BASE TABLE')
), missing_columns AS (
 SELECT e.table_name,e.column_name FROM expected e WHERE e.table_name NOT IN (SELECT table_name FROM missing_tables)
 AND NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=e.table_name AND c.column_name=e.column_name)
), grouped_columns AS (
 SELECT table_name,jsonb_agg(column_name ORDER BY column_name) AS columns FROM missing_columns GROUP BY table_name
)
SELECT jsonb_build_object(
 'expectedTableCount',(SELECT count(DISTINCT table_name) FROM expected),
 'missingTables',COALESCE((SELECT jsonb_agg(table_name ORDER BY table_name) FROM missing_tables),'[]'),
 'missingColumns',COALESCE((SELECT jsonb_object_agg(table_name,columns ORDER BY table_name) FROM grouped_columns),'{}'),
 'tableAndColumnContractPresent',NOT EXISTS(SELECT 1 FROM missing_tables) AND NOT EXISTS(SELECT 1 FROM missing_columns)
) AS hub_schema_readiness;
`;
fs.writeFileSync(path.resolve(__dirname, '../../docs/sql/hub-schema-readiness.sql'), sql, 'utf8');
console.log(`Prepared read-only readiness query for ${models.length} tables and ${rows.length} columns. No database connection made.`);
