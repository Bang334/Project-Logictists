const { PrismaClient } = require('@prisma/client');
const { readdir, stat, unlink } = require('node:fs/promises');
const { join, resolve } = require('node:path');

async function expireDriverGps(db, retentionDays, batchSize = 5000) {
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 365 ||
      !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 5000) {
    throw new Error('Invalid Hub Driver GPS retention settings');
  }
  // The partial receivedAt index covers this scope. Legacy GPS and evidence are outside retention.
  return db.$executeRaw`WITH expired AS (
    SELECT id FROM gps_events WHERE "executionSessionId" IS NOT NULL
      AND "receivedAt" < clock_timestamp() - make_interval(days => ${retentionDays}::int)
    ORDER BY "receivedAt" LIMIT ${batchSize} FOR UPDATE SKIP LOCKED
  ) DELETE FROM gps_events USING expired WHERE gps_events.id = expired.id`;
}

async function cleanOrphanDriverPhotos(db, root, cutoff = new Date(Date.now() - 86_400_000)) {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
  let removed = 0;
  for (const entry of entries) {
    // The age floor exceeds the maximum upload transaction, including DB validation.
    if (!entry.isFile() || !/^[a-f0-9-]{36}\.photo$/.test(entry.name)) continue;
    const path = join(root, entry.name);
    try {
      if ((await stat(path)).mtime >= cutoff) continue;
      if (await db.driverPackageProof.findUnique({ where: { storageKey: entry.name }, select: { id: true } })) continue;
      await unlink(path);
      removed++;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return removed;
}

async function main() {
  const target = new URL(process.env.DATABASE_URL ?? '');
  if (process.argv[2] !== '--qa-disposable' || !['127.0.0.1', 'localhost'].includes(target.hostname) ||
      target.port !== '55439' || target.pathname !== '/tms_roles_test' || !process.env.DRIVER_PROOF_STORAGE_ROOT) {
    throw new Error('Expected the approved local disposable database and an explicit private storage root');
  }
  const db = new PrismaClient();
  try {
    const gps = await expireDriverGps(db, Number(process.env.DRIVER_GPS_RETENTION_DAYS ?? '30'));
    const orphanPhotos = await cleanOrphanDriverPhotos(db, resolve(process.env.DRIVER_PROOF_STORAGE_ROOT));
    process.stdout.write(JSON.stringify({ gps, orphanPhotos }) + '\n');
  } finally { await db.$disconnect(); }
}

module.exports = { expireDriverGps, cleanOrphanDriverPhotos };
if (require.main === module) main().catch(() => {
  process.stderr.write('Hub Driver QA maintenance failed. Verify local database and storage configuration.\n');
  process.exitCode = 1;
});
