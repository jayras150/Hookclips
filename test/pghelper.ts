/**
 * Shared harness for the tests that need a real database.
 *
 * Every fixture gets its own throwaway schema in the configured Postgres
 * instance, so one test can never see another test's rows (the SQLite tests
 * relied on a fresh `:memory:` per fixture for the same reason) and the
 * operator's real tables are never touched.
 *
 * When no database is configured the tests are skipped with a loud reason
 * instead of silently passing: a green run that skipped the store proves
 * nothing.
 */
import crypto from "node:crypto";
import { PostgresJobStore, quoteIdent, testDatabaseUrl } from "../src/store.ts";

/** Why the database-backed tests should be skipped, or `null` when they can run. */
export function skipReason(): string | null {
  if (testDatabaseUrl() !== "") return null;
  return (
    "TEST_DATABASE_URL (or DATABASE_URL) is not set, so the store cannot be exercised. " +
    "Start a Postgres instance and export TEST_DATABASE_URL=postgresql://user:pass@host:5432/db"
  );
}

export interface TestStore {
  store: PostgresJobStore;
  /** Drops the throwaway schema and closes the pool. Safe to call twice. */
  dispose(): Promise<void>;
}

export async function openTestStore(): Promise<TestStore> {
  const url = testDatabaseUrl();
  if (url === "") throw new Error(skipReason() ?? "no database");
  const schema = "test_" + crypto.randomUUID().replace(/-/g, "_");
  const store = new PostgresJobStore(url, { schema, max: 2 });
  await store.migrate();
  let disposed = false;
  return {
    store,
    async dispose() {
      if (disposed) return;
      disposed = true;
      try {
        await store.sql.unsafe(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`);
      } finally {
        await store.close();
      }
    },
  };
}