import type { SQLiteDatabase } from "expo-sqlite";
import type { SqlConnection } from "../offline-queue/sqlite-store";
import { openTelemetryStore } from "./sqlite";

function connection(db: SQLiteDatabase): SqlConnection {
  return {
    run: (sql, ...values) => db.runAsync(sql, ...values),
    all: (sql, ...values) => db.getAllAsync(sql, ...values),
    exec: sql => db.execAsync(sql),
  };
}
let store: ReturnType<typeof openTelemetryStore> | undefined;
export function gpsDeviceStore() {
  store ??= import("./native-database").then(({ openDatabaseAsync }) => openDatabaseAsync("driver-v2-dv5-telemetry.db")).then(db => {
    let tail = Promise.resolve();
    return openTelemetryStore({
      ...connection(db),
      transaction<T>(work: (connection: SqlConnection) => Promise<T>) {
        const job = tail.then(async () => {
          const result: T[] = [];
          await db.withExclusiveTransactionAsync(async tx => { result.push(await work(connection(tx))); });
          return result[0];
        });
        tail = job.then(() => undefined, () => undefined);
        return job;
      },
    });
  }).catch(error => { store = undefined; throw error; });
  return store;
}
