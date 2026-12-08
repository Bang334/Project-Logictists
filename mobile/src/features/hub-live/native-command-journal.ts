import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import type { SqlConnection } from "../driver-v2/offline-queue/sqlite-store";
import { openLiveCommandStore, type CommandJournalKind } from "./command-journal";

export const liveCommandDatabaseName = "smart-tms-hub-live-v1.db";
function connection(database: SQLiteDatabase): SqlConnection {
  return {
    run: (sql, ...params) => database.runAsync(sql, ...params),
    all: (sql, ...params) => database.getAllAsync(sql, ...params),
    exec: sql => database.execAsync(sql),
  };
}

let opening: Promise<Parameters<typeof openLiveCommandStore>[0]> | undefined;
const stores = new Map<CommandJournalKind, ReturnType<typeof openLiveCommandStore>>();
export function liveCommandStore(kind: CommandJournalKind = "ASSIGNMENT") {
  const existing = stores.get(kind);
  if (existing) return existing;
  opening ??= openDatabaseAsync(liveCommandDatabaseName).then(database => {
    let tail = Promise.resolve();
    const port: Parameters<typeof openLiveCommandStore>[0] = {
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
    };
    return port;
  }).catch(error => { opening = undefined; throw error; });
  const store = opening.then(database => openLiveCommandStore(database, kind)).catch(error => { stores.delete(kind); throw error; });
  stores.set(kind, store);
  return store;
}
