-- Read-only catalog inspection; safe even when application tables are missing.
SELECT jsonb_build_object(
 'tables', (SELECT COALESCE(jsonb_agg(t.table_name ORDER BY t.table_name),'[]') FROM information_schema.tables t WHERE t.table_schema='public' AND t.table_type='BASE TABLE'),
 'branchLinks', (SELECT COALESCE(jsonb_agg(jsonb_build_object('table',c.table_name,'column',c.column_name,'type',c.udt_name) ORDER BY c.table_name,c.column_name),'[]') FROM information_schema.columns c WHERE c.table_schema='public' AND c.column_name IN ('branchId','homeBranchId','managingBranchId','regionId')),
 'customerTables', (SELECT COALESCE(jsonb_agg(jsonb_build_object('table',c.table_name,'column',c.column_name,'type',c.udt_name) ORDER BY c.table_name,c.ordinal_position),'[]') FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name LIKE '%customer%')
) AS hub_schema_inventory;
