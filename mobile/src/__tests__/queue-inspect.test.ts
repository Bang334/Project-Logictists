import { DatabaseSync } from "node:sqlite";
import { inspectQueues } from "../features/driver-v2/queue-inspect";

let mockDb: DatabaseSync;
let mockExists = true;
const mockOpen = jest.fn(async () => ({
  execAsync: (sql: string) => mockDb.exec(sql),
  getAllAsync: (sql: string, ...args: string[]) => mockDb.prepare(sql).all(...args),
  getFirstAsync: (sql: string, ...args: string[]) => mockDb.prepare(sql).get(...args),
  closeAsync: jest.fn(),
}));
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: () => mockOpen() }));
jest.mock("expo-file-system", () => ({
  Paths: { document: "root" }, File: class { exists = mockExists; },
}));
const scope = { authority: "a", ownerId: "me", driverId: "d", tripId: "t", assignmentId: "as" };

it("counts only the assignment and retains expired pending rows without writes", async () => {
  mockDb = new DatabaseSync(":memory:");
  mockDb.exec(`
    CREATE TABLE driver_gps(seq INTEGER, execution_id, owner_id, trip_id, assignment_id, received_at);
    INSERT INTO driver_gps VALUES (1,'old','["a","me"]','t','as',NULL),(2,'old','["a","me"]','t','as',100),
      (3,'foreign','["a","other"]','t','as',NULL),(4,'old','["a","me"]','t','as',NULL),(5,'wrong','["a","me"]','t','b',NULL);
    CREATE TABLE driver_gps_quarantine(seq INTEGER,reason);
    INSERT INTO driver_gps_quarantine VALUES(4,'INVALID_GPS_SAMPLE');
    CREATE TABLE live_photo(key, scope, state);
    INSERT INTO live_photo VALUES('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','["a","me","t","as","old"]','PENDING'),
      ('bad','["a","other","t","as","foreign"]','REVIEW');
    CREATE TABLE hub_live_start(authority,owner,driver,trip,assignment,state,updated_at);
    INSERT INTO hub_live_start VALUES('a','me','d','t','as','NEVER_SENT',100),('a','other','d','t','as','NEVER_SENT',200);`);
  const lines = await inspectQueues(scope, {id:"old",expiresAt:"2020-01-01T00:00:00Z"});
  expect(lines.join(" ")).toContain("hết hạn · chờ 1 · từ chối 1 · ACK 1");
  expect(lines.join(" ")).not.toMatch(/foreign|wrong|Chưa xác minh/);
  expect(lines.join(" ")).toContain("tìm thấy 1/1");
  expect(lines).toContain("Bắt đầu · chờ 1");
  expect((await inspectQueues(scope))[0]).toContain("chưa xác minh hạn");
  await inspectQueues({...scope,ownerId:"next"}, {id:"new",expiresAt:"2030-01-01T00:00:00Z"});
  expect(mockDb.prepare("SELECT state FROM live_photo WHERE key LIKE 'aaaa%'").get()).toEqual({state:"PENDING"});
  expect(mockDb.prepare("SELECT count(*) AS n FROM driver_gps WHERE execution_id='old'").get()).toEqual({n:3});
  expect(mockDb.prepare("SELECT total_changes() AS n").get()).toEqual({n:10});
  mockDb.close();
});
it("does not create missing stores", async () => {
  mockExists = false;
  mockOpen.mockClear();
  expect((await inspectQueues(scope)).every(line => line.includes("Không thấy tệp"))).toBe(true);
  expect(mockOpen).not.toHaveBeenCalled();
});