import { DatabaseSync } from "node:sqlite";
import type {
  D1Database,
  D1Meta,
  D1PreparedStatement,
  D1Result,
} from "@ci/cf";

function normalizeValue(value: unknown): string | number | bigint | null | Uint8Array {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  return JSON.stringify(value);
}

interface Prepared extends D1PreparedStatement {
  readonly query: string;
  readonly params: unknown[];
}

/** D1-compatible database backed by real local SQLite (Node built-in). */
export function createSqliteD1(schemaSql: string): D1Database {
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);

  const prepare = (query: string): D1PreparedStatement => {
    const make = (params: unknown[]): Prepared => ({
      query,
      params,
      bind(...values: unknown[]) {
        return make(values.map(normalizeValue));
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        const statement = db.prepare(query);
        const row = statement.get(...(params as never[])) as
          | Record<string, unknown>
          | undefined;
        if (row === undefined || row === null) return null;
        if (colName !== undefined) {
          const value = row[colName];
          return (value === undefined ? null : value) as T;
        }
        return row as T;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const statement = db.prepare(query);
        const rows = statement.all(...(params as never[])) as T[];
        return { results: rows, success: true, meta: {} };
      },
      async run(): Promise<D1Result> {
        return runOne(query, params);
      },
    });
    return make([]);
  };

  const runOne = (query: string, params: unknown[]): D1Result => {
    const statement = db.prepare(query);
    const info = statement.run(...(params as never[]));
    const meta: D1Meta = {
      changes: Number(info.changes),
      last_row_id: Number(info.lastInsertRowid),
    };
    return { results: [], success: true, meta };
  };

  return {
    prepare,
    async batch<T = Record<string, unknown>>(
      statements: D1PreparedStatement[],
    ): Promise<D1Result<T>[]> {
      db.exec("BEGIN");
      try {
        const results: D1Result[] = [];
        for (const statement of statements) {
          const prepared = statement as Prepared;
          const match = /^\s*(SELECT|PRAGMA|WITH)\b/i.exec(prepared.query);
          if (match) {
            const rows = db
              .prepare(prepared.query)
              .all(...(prepared.params as never[]));
            results.push({ results: rows, success: true, meta: {} });
          } else {
            results.push(runOne(prepared.query, prepared.params));
          }
        }
        db.exec("COMMIT");
        return results as D1Result<T>[];
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(query: string) {
      db.exec(query);
      return { count: 1, duration: 0 };
    },
  };
}
