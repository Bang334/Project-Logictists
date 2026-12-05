-- Read-only. Fill the same application Admin username and batchKey used in the import.
-- A dry run deliberately saves no command row; this query only confirms a committed run.
SELECT pc.status, pc.result AS import_result, pc."createdAt", pc."updatedAt"
FROM processed_commands pc JOIN users u ON u.id=pc."actorUserId"
WHERE u.username='DIEN_TEN_DANG_NHAP_ADMIN_HIEN_CO'
  AND pc."commandType"='HUB_MASTER_DATA_IMPORT'
  AND pc."idempotencyKey"='master-data-20261201-001';
