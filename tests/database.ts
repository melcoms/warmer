// Cloudflare's database, played by SQLite in memory. It runs the real migrations, so the real SQL is tested.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Env, Statement } from "../worker/env.ts";

interface Ready extends Statement {
  run(): void;
}

export function createDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) sqlite.exec(readFileSync(`migrations/${file}`, "utf8"));

  const prepare = (sql: string): Ready => {
    let values: SQLInputValue[] = [];
    // Values for "?1" and "?2" have to be passed by name.
    const bound = () => (/\?\d/.test(sql) ? [Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v]))] : values);
    const statement: Ready = {
      bind(...given) {
        values = given as SQLInputValue[];
        return statement;
      },
      all: async <T>() => ({ results: sqlite.prepare(sql).all(...(bound() as SQLInputValue[])) as T[] }),
      run: () => void sqlite.prepare(sql).run(...(bound() as SQLInputValue[])),
    };
    return statement;
  };

  const DB: Env["DB"] = {
    prepare,
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        for (const statement of statements) (statement as Ready).run();
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const rows = (sql: string) => sqlite.prepare(sql).all().map((row) => ({ ...row }));
  return { DB, rows };
}
