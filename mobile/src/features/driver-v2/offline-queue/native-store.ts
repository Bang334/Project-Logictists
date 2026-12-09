import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { createSqliteQueueStore, type SqlConnection } from "./sqlite-store";

function connection(database: SQLiteDatabase): SqlConnection {
  return {
    run: (sql, ...values) => database.runAsync(sql, ...values),
    all: (sql, ...values) => database.getAllAsync(sql, ...values),
    exec: sql => database.execAsync(sql),
  };
}

let store: ReturnType<typeof createSqliteQueueStore> | undefined;
export function openDriverQueue() {
  store ??= openDatabaseAsync("driver-v2-dv4-fixture.db").then(database => {
    let tail = Promise.resolve();
    return createSqliteQueueStore({
      ...connection(database),
      transaction<T>(work: (sql: SqlConnection) => Promise<T>) {
        const job = tail.then(async () => {
          const results: T[] = [];
          await database.withExclusiveTransactionAsync(async transaction => {
            results.push(await work(connection(transaction)));
          });
          return results[0];
        });
        tail = job.then(() => undefined, () => undefined);
        return job;
      },
    });
  }).catch(error => { store = undefined; throw error; });
  return store;
}
