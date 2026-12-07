import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import type { SqlConnection } from "../driver-v2/offline-queue/sqlite-store";
import { openLiveCommandStore } from "./command-journal";

export const liveCommandDatabaseName = "smart-tms-hub-live-v1.db";
function connection(database: SQLiteDatabase): SqlConnection {
  return {
    run: (sql, ...params) => database.runAsync(sql, ...params),
    all: (sql, ...params) => database.getAllAsync(sql, ...params),
    exec: sql => database.execAsync(sql),
  };
}

let store: ReturnType<typeof openLiveCommandStore> | undefined;
export function liveCommandStore() {
  store ??= openDatabaseAsync(liveCommandDatabaseName).then(database => {
    let tail = Promise.resolve();
    return openLiveCommandStore({
      ...connection(database),
      transaction<T>(work: (tx: SqlConnection) => Promise<T>) {
        const task = tail.then(async () => {
          const results: T[] = [];
          await database.withExclusiveTransactionAsync(async tx => { results.push(await work(connection(tx))); });
          return results[0];
        });
        tail = task.then(() => undefined, () => undefined);
        return task;
      },
    });
  }).catch(error => { store = undefined; throw error; });
  return store;
}
