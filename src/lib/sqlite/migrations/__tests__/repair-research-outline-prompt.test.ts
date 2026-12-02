import { createRequire } from "node:module"
import initSqlJs from "sql.js/dist/sql-wasm.js"
import { beforeAll, describe, expect, it } from "vitest"
import { ensurePromptTemplatesTable } from "../add-prompt-templates-table"
import { MIGRATIONS } from "../migration-runner"
import {
  CORRUPTED_RESEARCH_OUTLINE_PROMPT,
  REPAIRED_RESEARCH_OUTLINE_PROMPT,
  repairResearchOutlinePrompt
} from "../repair-research-outline-prompt"

const require = createRequire(import.meta.url)
let SQL: Awaited<ReturnType<typeof initSqlJs>>
beforeAll(async () => {
  SQL = await initSqlJs({
    locateFile: () => require.resolve("sql.js/dist/sql-wasm.wasm")
  })
})

const insert = (
  db: InstanceType<typeof SQL.Database>,
  id: string,
  userPrompt: string,
  tags: string
) =>
  db.run(
    "INSERT INTO prompt_templates (id, title, userPrompt, tags, createdAt, sortOrder) VALUES (?, 't', ?, ?, 0, 0)",
    [id, userPrompt, tags]
  )

describe("repair-research-outline-prompt migration", () => {
  it("is registered after the search index migration", () => {
    expect(
      MIGRATIONS.find((m) => m.name === "repair-research-outline-prompt")
        ?.version
    ).toBe(28)
  })

  it("repairs the shipped text and tag but leaves edited templates alone", () => {
    const db = new SQL.Database()
    ensurePromptTemplatesTable(db)
    insert(
      db,
      "shipped",
      CORRUPTED_RESEARCH_OUTLINE_PROMPT,
      '["research","outline-solid","structure"]'
    )
    insert(
      db,
      "edited",
      `${CORRUPTED_RESEARCH_OUTLINE_PROMPT} Keep it short.`,
      '["outline-solid"]'
    )
    insert(db, "untagged", CORRUPTED_RESEARCH_OUTLINE_PROMPT, "")
    db.run("UPDATE prompt_templates SET tags = NULL WHERE id = 'untagged'")

    repairResearchOutlinePrompt(db)
    repairResearchOutlinePrompt(db)

    const rows = Object.fromEntries(
      db
        .exec("SELECT id, userPrompt, tags FROM prompt_templates")[0]
        .values.map(([id, prompt, tags]) => [id, { prompt, tags }])
    )
    expect(rows.shipped).toEqual({
      prompt: REPAIRED_RESEARCH_OUTLINE_PROMPT,
      tags: '["research","outline","structure"]'
    })
    expect(rows.edited).toEqual({
      prompt: `${CORRUPTED_RESEARCH_OUTLINE_PROMPT} Keep it short.`,
      tags: '["outline-solid"]'
    })
    expect(rows.untagged).toEqual({
      prompt: REPAIRED_RESEARCH_OUTLINE_PROMPT,
      tags: null
    })
    db.close()
  })
})
