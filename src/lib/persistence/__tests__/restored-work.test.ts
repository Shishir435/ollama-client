import { createRequire } from "node:module"
import { isCompactedTurnRequest } from "@ollama-client/contracts/turns"
import type { Database } from "@sqlite.org/sqlite-wasm"
import initSqlJs from "sql.js/dist/sql-wasm.js"
import { expect, it } from "vitest"
import { settleRestoredWork } from "../restored-work"

const require = createRequire(import.meta.url)

it("leaves nothing in a restored backup for the next start to take up", async () => {
  const SQL = await initSqlJs({
    locateFile: () => require.resolve("sql.js/dist/sql-wasm.wasm")
  })
  const db = new SQL.Database()
  db.run(`
    CREATE TABLE turn_runs (id TEXT, status TEXT, request TEXT, updatedAt INTEGER);
    CREATE TABLE tool_loop_runs (requestId TEXT);
    CREATE TABLE model_pull_runs (id TEXT, status TEXT, updatedAt INTEGER);
    INSERT INTO turn_runs VALUES
      ('live', 'generating', '{"version":1,"context":{}}', 1),
      ('stopping', 'cancelling', '{"version":1,"context":{}}', 1),
      ('old', 'completed', 'kept', 1);
    INSERT INTO tool_loop_runs VALUES ('live');
    INSERT INTO model_pull_runs VALUES ('a', 'running', 1), ('b', 'completed', 1);
  `)
  /** The two calls the engine's database has that sql.js spells differently. */
  settleRestoredWork({
    exec: (statement: string | { sql: string; bind: (string | number)[] }) =>
      typeof statement === "string"
        ? db.run(statement)
        : db.run(statement.sql, statement.bind),
    transaction: (body: () => void) => body()
  } as unknown as Database)

  const rows = (sql: string) => db.exec(sql)[0]?.values ?? []
  expect(rows("SELECT id, status FROM turn_runs")).toEqual([
    ["live", "cancelled"],
    ["stopping", "cancelled"],
    ["old", "completed"]
  ])
  const requests = rows("SELECT request FROM turn_runs").flat().map(String)
  expect(isCompactedTurnRequest(JSON.parse(requests[0]))).toBe(true)
  expect(requests[2]).toBe("kept")
  expect(rows("SELECT * FROM tool_loop_runs")).toEqual([])
  expect(rows("SELECT id, status FROM model_pull_runs")).toEqual([
    ["a", "cancelled"],
    ["b", "completed"]
  ])
})
