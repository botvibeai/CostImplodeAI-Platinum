import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { D1Database } from "@ci/cf";
import { createSqliteD1 } from "./sqlite-d1";

export * from "./sqlite-d1";
export * from "./fakes";

const schemaPath = fileURLToPath(
  new URL("../../db/migrations/0001_init.sql", import.meta.url),
);

/** The full D1 schema (packages/db/migrations/0001_init.sql). */
export const SCHEMA_SQL: string = readFileSync(schemaPath, "utf8");

/** Fresh in-memory SQLite database with the real D1 schema applied. */
export function createTestDb(): D1Database {
  return createSqliteD1(SCHEMA_SQL);
}
