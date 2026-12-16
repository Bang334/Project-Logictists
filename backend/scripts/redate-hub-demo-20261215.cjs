// node scripts/redate-hub-demo-20261215.cjs [--dry-run | --confirm]
// Only live hub orders. The rolling simulator uses its own relative clock.
const fs = require('node:fs');
const path = require('node:path');
const { PrismaClient } = require('@prisma/client');
const { inspectDatabase } = require('./refresh-order-dates-today.cjs');

const start = Date.parse('2026-12-15T00:00:00+07:00');
const day = 86400000;

async function run(tx, write) {
  const rows = await tx.$queryRaw`
    SELECT o.id, o.version, o."orderedAt", o."submittedAt", o."serviceConfirmedAt",
      s.position IS NOT NULL AS demo, now() AS clock,
      COALESCE(CASE WHEN b."overrideCostPenalty" THEN b."deliveryGraceDays" END,
               c."deliveryGraceDays") AS days,
      EXISTS (SELECT FROM packages p WHERE p."orderId" = o.id)
      AND NOT EXISTS (SELECT FROM packages p WHERE p."orderId" = o.id AND
        (p.status <> 'READY' OR p."measurementSource" <> 'DEMO' OR p."currentTripId" IS NOT NULL))
      AND NOT EXISTS (SELECT FROM order_items i JOIN allocations a ON a."orderItemId" = i.id
                      WHERE i."orderId" = o.id)
      AND NOT EXISTS (SELECT FROM order_stops t WHERE t."orderId" = o.id
                      AND (t."windowStart" IS NOT NULL OR t."windowEnd" IS NOT NULL))
      AND o.status = 'CONFIRMED' AS eligible
    FROM orders o LEFT JOIN schedule_demo_orders s ON s."orderId" = o.id
    LEFT JOIN system_settings b ON b."branchId" = o."branchId"
    LEFT JOIN system_settings c ON c."scopeType" = 'COMPANY'
    WHERE o.status IN ('CONFIRMED','DRAFT')
    ORDER BY o."orderedAt", o.id`;
  const demo = rows.filter(r => r.demo);
  if (demo.length !== 500 || demo.some(r => !r.eligible || !r.submittedAt || !r.serviceConfirmedAt))
    throw Error('Bộ 500 đơn demo đã thay đổi hoặc có đơn không an toàn để dời.');
  const first = +demo[0].orderedAt;
  const span = +demo.at(-1).orderedAt - first;
  const end = Math.min(...demo.map(r => Math.min(+r.submittedAt, +r.serviceConfirmedAt)));
  if (end < start || end >= start + day || span <= 0) throw Error('Mốc thời gian không phù hợp.');
  const changes = [];
  let lateBefore = 0;
  let lateAfter = 0;
  for (const r of rows) {
    if (!Number.isInteger(r.days)) throw Error('Thiếu cấu hình hạn giao.');
    // Compress the original timeline up to the earliest submission, preserving ties.
    const target = r.demo ? start + Math.round(((+r.orderedAt - first) / span) * (end - start)) : +r.orderedAt;
    if (target < start || target >= start + day) throw Error('Có đơn ngoài bộ demo khác ngày 15/12.');
    if (+r.orderedAt + r.days * day < +r.clock) lateBefore++;
    if (target + r.days * day < +r.clock) lateAfter++;
    if (target !== +r.orderedAt) changes.push({id:r.id, version:r.version, old:r.orderedAt, next:new Date(target)});
  }
  console.log({checked:rows.length, changes:changes.length, lateBefore, lateAfter});
  if (lateAfter) throw Error('Ngày 15/12 không còn đủ để tránh trễ.');
  if (!write || !changes.length) return;
  const dir = path.join(process.env.LOCALAPPDATA || require('node:os').homedir(), 'Project-Logictists', 'backups');
  fs.mkdirSync(dir, { recursive:true });
  const backup = path.join(dir, 'hub-dates-' + Date.now() + '.json');
  fs.writeFileSync(backup, JSON.stringify(changes), {flag:'wx'});
  console.log('Backup', backup);
  const count = await tx.$executeRaw`
    UPDATE orders o SET "orderedAt" = v.next, version = o.version + 1, "updatedAt" = now()
    FROM jsonb_to_recordset(${JSON.stringify(changes)}::jsonb)
      AS v(id text, version int, old timestamptz, next timestamptz)
    WHERE o.id = v.id AND o.version = v.version AND o."orderedAt" = v.old AND o.status = 'CONFIRMED'`;
  if (count !== changes.length) throw Error('Dữ liệu đã thay đổi, hủy giao dịch.');
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--dry-run','--confirm'].includes(args[0])))
    throw Error('Chỉ dùng --dry-run hoặc --confirm');
  const write = args[0] === '--confirm';
  const db = inspectDatabase(process.env.DATABASE_URL);
  if (process.env.NODE_ENV === 'production' ||
      (write && !db.isLocal && process.env.ALLOW_TEST_DATA_MUTATION !== 'true'))
    throw Error('Không được phép cập nhật dữ liệu demo.');
  const client = new PrismaClient();
  try {
    await client.$transaction(tx => run(tx, write), { isolationLevel:'Serializable', timeout:30000 });
    console.log(write ? 'Đã commit' : 'Chỉ xem trước');
  } finally {
    await client.$disconnect();
  }
}
main().catch(e => { console.error(e.code || e.message); process.exitCode = 1; });
