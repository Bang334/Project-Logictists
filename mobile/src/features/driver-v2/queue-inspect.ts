import { File, Paths } from "expo-file-system";
import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import type { CommandScope } from "../hub-live/command-journal";

async function inspect(label: string, name: string, read: (db: SQLiteDatabase) => Promise<string[]>) {
  try {
    if (!new File(Paths.document, "SQLite", name).exists) return [label + " · Không thấy tệp dữ liệu"];
    const db = await openDatabaseAsync(name, { useNewConnection: true });
    try {
      await db.execAsync("PRAGMA query_only=ON");
      return await read(db);
    } finally { await db.closeAsync(); }
  } catch { return [label + " · Chưa xác minh"]; }
}

function time(value: number | null) {
  return value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString("vi-VN") : "chưa ghi nhận";
}

export async function inspectQueues({ authority, ownerId, tripId, assignmentId, driverId }: CommandScope,
  lease?: { id: string; expiresAt: string }) {
  function execution(id: string) {
    const end = lease?.id === id ? Date.parse(lease.expiresAt) : NaN;
    return (lease?.id === id ? "Phiên hiện tại · " : "Phiên trước · ") + id.slice(0, 8) + " · " + (!Number.isFinite(end) ? "chưa xác minh hạn" : end > Date.now() ? "còn hạn" : "hết hạn");
  }
  const gps = await inspect("GPS", "driver-v2-dv5-telemetry.db", async db => {
    const rows = await db.getAllAsync<{id: string; pending: number; ack: number; received: number | null; rejected: number; reason: string | null}>(`
      SELECT g.execution_id id, count(g.received_at) ack, max(g.received_at) received,
        count(q.seq) rejected, sum(CASE WHEN g.received_at IS NULL AND q.seq IS NULL THEN 1 ELSE 0 END) pending,
        (SELECT r.reason FROM driver_gps_quarantine r JOIN driver_gps s ON s.seq=r.seq
         WHERE s.owner_id=g.owner_id AND s.trip_id=g.trip_id AND s.assignment_id=g.assignment_id
         AND s.execution_id=g.execution_id ORDER BY s.seq DESC LIMIT 1) reason
      FROM driver_gps g LEFT JOIN driver_gps_quarantine q ON q.seq=g.seq
      WHERE g.owner_id=? AND g.trip_id=? AND g.assignment_id=? GROUP BY g.execution_id ORDER BY max(g.seq) DESC`,
    JSON.stringify([authority, ownerId]), tripId, assignmentId);
    return rows.length ? rows.map(row => `GPS · ${execution(row.id)} · chờ ${row.pending} · từ chối ${row.rejected} · ACK ${row.ack} · máy chủ nhận gần nhất ${time(row.received)}` +
      (row.reason ? " · lỗi theo thứ tự mẫu: " + row.reason : "")) : ["GPS · Không có mẫu trong phạm vi chuyến"];
  });
  const photos = await inspect("Ảnh", "smart-tms-hub-live-photos-v1.db", async db => {
    const rows = await db.getAllAsync<{key: string; id: string; state: string}>(`
      SELECT key, json_extract(scope,'$[4]') id, state FROM live_photo WHERE state IN ('PENDING','REVIEW')
      AND json_extract(scope,'$[0]')=? AND json_extract(scope,'$[1]')=? AND json_extract(scope,'$[2]')=? AND json_extract(scope,'$[3]')=?`,
    authority, ownerId, tripId, assignmentId);
    return rows.length ? [...new Set(rows.map(row => row.id))].map(id => {
      const group = rows.filter(row => row.id === id);
      const pending = group.filter(row => row.state === "PENDING").length;
      const files = group.filter(row => /^[a-f0-9-]{36}$/.test(row.key) && new File(Paths.document, "hub-live-photos", row.key + ".jpg").exists);
      return `Ảnh · ${execution(id)} · chờ ${pending} · cần kiểm tra ${group.length - pending} · tìm thấy ${files.length}/${group.length} tệp`;
    }) : ["Ảnh · 0 chờ · 0 cần kiểm tra"];
  });
  const commands = await inspect("Lệnh", "smart-tms-hub-live-v1.db", async db => {
    const lines: string[] = [];
    for (const [table, title] of [["hub_live_command", "Phân công"], ["hub_live_start", "Bắt đầu"], ["hub_live_finish", "Hoàn thành"]]) {
      if (!await db.getFirstAsync("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", table)) {
        lines.push(title + " · Chưa có bảng lệnh");
        continue;
      }
      const row = await db.getFirstAsync<{n: number; attempt: number | null}>(`SELECT count(*) n,
        max(CASE WHEN state='SENT_UNCERTAIN' THEN updated_at END) attempt FROM ${table}
        WHERE authority=? AND owner=? AND driver=? AND trip=? AND assignment=? AND state IN ('NEVER_SENT','SENT_UNCERTAIN')`,
      authority, ownerId, driverId, tripId, assignmentId);
      if (row) lines.push(title + " · chờ " + row.n + (row.attempt ? " · thử gửi " + time(row.attempt) : ""));
    }
    return lines;
  });
  return [...gps, ...photos, ...commands];
}
