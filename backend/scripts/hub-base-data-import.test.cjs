const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Prisma } = require('@prisma/client');
const { migrationStatements } = require('./sql-migration-statements.cjs');
const sql = fs.readFileSync(path.resolve(__dirname, '../../docs/sql/hub-base-data-import.sql'), 'utf8');

test('import is one self-contained statement, with input declared before its use', () => {
  const statements = migrationStatements(sql);
  assert.equal(statements.length, 1);
  assert.match(statements[0], /DO \$import\$\s+DECLARE dry_run boolean := true;/);
  assert.doesNotMatch(sql, /hub_master_input|hub_master_result|CREATE\s+TEMP\s+TABLE/i);
  const input = JSON.parse(sql.split('$hub_input$')[1]);
  for (const name of ['regions','branches','warehouses','serviceRoutes','employees','vehicleTypes','vehicles','drivers','accounts']) assert.ok(Array.isArray(input[name]), name);
});

test('preview uses an uncaught exception after writes and preserves the separate apply path', () => {
  assert.doesNotMatch(sql, /\bEXCEPTION\s+WHEN\b/i);
  const checkpoint = sql.lastIndexOf('IF dry_run THEN');
  assert.ok(checkpoint > sql.indexOf("SET status='COMPLETED'"));
  assert.match(sql.slice(checkpoint), /ERRCODE='PZ001', MESSAGE='HUB_IMPORT_PREVIEW_ONLY_NO_DATA_SAVED', DETAIL=import_result::text/);
  assert.match(sql, /IF dry_run THEN\s+RAISE EXCEPTION USING ERRCODE='PZ001'[^;]+previousResult/);
  const apply = sql.replace('dry_run boolean := true;', 'dry_run boolean := false;');
  assert.equal(migrationStatements(apply).length, 1);
  assert.doesNotMatch(apply, /\b(COMMIT|ROLLBACK)\s*;/);
});

test('persistent INSERTs supply known and required Prisma columns', () => {
  const models = new Map(Prisma.dmmf.datamodel.models.map(m => [m.dbName ?? m.name, m]));
  let checked = 0;
  for (const match of sql.matchAll(/INSERT INTO\s+([a-z_]+)\s*\(([^)]+)\)/g)) {
    const model = models.get(match[1]);
    assert.ok(model, 'Unknown persistent table: ' + match[1]);
    const columns = match[2].split(',').map(c => c.trim().replaceAll('"', ''));
    const fields = model.fields.filter(f => f.kind !== 'object');
    for (const column of columns) assert.ok(fields.some(f => (f.dbName ?? f.name) === column), match[1] + '.' + column);
    for (const field of fields.filter(f => f.isRequired && !f.hasDefaultValue)) assert.ok(columns.includes(field.dbName ?? field.name), match[1] + '.' + field.name + ' is required');
    checked++;
  }
  assert.equal(checked, 12);
});
