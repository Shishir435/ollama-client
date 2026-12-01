import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() }
}))

const ensureMessageSearchIndex = vi.fn<(db: unknown) => string>(() => "present")
vi.mock("../add-message-search-index", () => ({
  ensureMessageSearchIndex: (db: unknown) => ensureMessageSearchIndex(db)
}))

const ensureSessionsConnectorSelectionColumn = vi.fn()
vi.mock("../add-session-connector-selection-column", () => ({
  ensureSessionsConnectorSelectionColumn: (db: unknown) =>
    ensureSessionsConnectorSelectionColumn(db)
}))

const ensureSessionsTitleSourceColumn = vi.fn()
vi.mock("../add-session-title-source-column", () => ({
  ensureSessionsTitleSourceColumn: (db: unknown) =>
    ensureSessionsTitleSourceColumn(db)
}))

const ensureSessionsContextOverridesColumn = vi.fn()
vi.mock("../add-session-context-overrides-column", () => ({
  ensureSessionsContextOverridesColumn: (db: unknown) =>
    ensureSessionsContextOverridesColumn(db)
}))

const ensureMessagesThinkingColumn = vi.fn()
vi.mock("../add-thinking-column", () => ({
  ensureMessagesThinkingColumn: (db: unknown) =>
    ensureMessagesThinkingColumn(db)
}))

const ensureSessionsPinnedColumn = vi.fn()
vi.mock("../add-session-pinned-column", () => ({
  ensureSessionsPinnedColumn: (db: unknown) => ensureSessionsPinnedColumn(db)
}))

const ensureSessionsSystemPromptColumn = vi.fn()
vi.mock("../add-session-system-prompt-column", () => ({
  ensureSessionsSystemPromptColumn: (db: unknown) =>
    ensureSessionsSystemPromptColumn(db)
}))

vi.mock("../add-tool-loop-base-messages", () => ({
  ensureToolLoopBaseMessages: () => 0
}))

const ensureToolLoopRunsTable = vi.fn()
vi.mock("../add-tool-loop-runs-table", () => ({
  ensureToolLoopRunsTable: (db: unknown) => ensureToolLoopRunsTable(db)
}))

const ensureSessionsTagsColumn = vi.fn()
vi.mock("../add-session-tags-column", () => ({
  ensureSessionsTagsColumn: (db: unknown) => ensureSessionsTagsColumn(db)
}))

const ensureMessagesReplayArtifactColumn = vi.fn()
vi.mock("../add-message-replay-artifact-column", () => ({
  ensureMessagesReplayArtifactColumn: (db: unknown) =>
    ensureMessagesReplayArtifactColumn(db)
}))

const ensureMessagesUpdatedAtColumn = vi.fn()
vi.mock("../add-message-updated-at-column", () => ({
  ensureMessagesUpdatedAtColumn: (db: unknown) =>
    ensureMessagesUpdatedAtColumn(db)
}))

const ensureMessagesErrorColumn = vi.fn()
vi.mock("../add-message-error-column", () => ({
  ensureMessagesErrorColumn: (db: unknown) => ensureMessagesErrorColumn(db)
}))

const ensurePromptTemplatesTable = vi.fn()
vi.mock("../add-prompt-templates-table", () => ({
  ensurePromptTemplatesTable: (db: unknown) => ensurePromptTemplatesTable(db)
}))

const ensureModelPreferencesTable = vi.fn()
vi.mock("../add-model-preferences-table", () => ({
  ensureModelPreferencesTable: (db: unknown) => ensureModelPreferencesTable(db)
}))

const ensureTurnRunsTable = vi.fn()
vi.mock("../add-turn-runs-table", () => ({
  ensureTurnRunsTable: (db: unknown) => ensureTurnRunsTable(db)
}))

const ensureIngestionRunsTable = vi.fn()
vi.mock("../add-ingestion-runs-table", () => ({
  ensureIngestionRunsTable: (db: unknown) => ensureIngestionRunsTable(db)
}))

const ensureModelPullRunsTable = vi.fn()
vi.mock("../add-model-pull-runs-table", () => ({
  ensureModelPullRunsTable: (db: unknown) => ensureModelPullRunsTable(db)
}))

const ensureVectorCleanupReceiptsTable = vi.fn()
vi.mock("../add-vector-cleanup-receipts-table", () => ({
  ensureVectorCleanupReceiptsTable: (db: unknown) =>
    ensureVectorCleanupReceiptsTable(db)
}))

const ensureAgentRunChatLinkage = vi.fn()
const ensureAgentRunLinkageIndexes = vi.fn<(db: unknown) => number>(() => 0)
vi.mock("../add-agent-run-chat-linkage", () => ({
  ensureAgentRunChatLinkage: (db: unknown) => ensureAgentRunChatLinkage(db),
  ensureAgentRunLinkageIndexes: (db: unknown) =>
    ensureAgentRunLinkageIndexes(db)
}))

const rebuildAgentRunsTables = vi.fn()
const agentRunsTablesAreStale = vi.fn<(db: unknown) => boolean>(() => false)
vi.mock("../rebuild-agent-runs-tables", () => ({
  agentRunsTablesAreStale: (db: unknown) => agentRunsTablesAreStale(db),
  rebuildAgentRunsTables: (db: unknown) => rebuildAgentRunsTables(db)
}))

import {
  getSchemaVersion,
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  repairSchemaDrift,
  runMigrations,
  setSchemaVersion
} from "../migration-runner"

// Minimal MigrationDatabase stub that models `PRAGMA user_version`.
const makeDb = (
  initialVersion = 0,
  schema: {
    messages?: string[]
    sessions?: string[]
    tables?: string[]
    agentRunColumns?: string[]
  } = {}
) => {
  let userVersion = initialVersion
  const columns = {
    messages: schema.messages ?? [
      "thinking",
      "replayArtifact",
      "updatedAt",
      "error",
      "agentRunId",
      "agentHandoff"
    ],
    sessions: schema.sessions ?? [
      "pinned",
      "systemPrompt",
      "tags",
      "disabledConnectorIds",
      "titleSource",
      "contextOverrides"
    ]
  }
  const tables = new Set(
    schema.tables ?? [
      "tool_loop_runs",
      "prompt_templates",
      "model_preferences",
      "turn_runs",
      "ingestion_runs",
      "model_pull_runs",
      "vector_cleanup_receipts",
      "agent_runs",
      "agent_steps"
    ]
  )
  return {
    getVersion: () => userVersion,
    exec: vi.fn((sql: string) => {
      if (sql.includes("user_version")) {
        return [{ columns: ["user_version"], values: [[userVersion]] }]
      }
      return []
    }),
    run: vi.fn((sql: string) => {
      const match = /PRAGMA user_version = (\d+)/.exec(sql)
      if (match) userVersion = Number(match[1])
    }),
    prepare: vi.fn((sql: string) => {
      const tableInfoMatch =
        /PRAGMA table_info\((messages|sessions|agent_runs|agent_steps)\)/.exec(
          sql
        )
      const infoTable = tableInfoMatch?.[1]
      /*
       * The agent tables answer their own shape, because the drift repair asks
       * for columns rather than presence: a table left by an older build is
       * there and still wrong.
       */
      const agentColumns: Record<string, string[]> = {
        agent_runs: schema.agentRunColumns ?? [
          "id",
          "status",
          "checkpoint",
          "createdAt",
          "updatedAt",
          "sessionId",
          "requestMessageId",
          "resultMessageId",
          "parentRunId"
        ],
        agent_steps: ["id", "runId", "stepId", "status", "receipt", "createdAt"]
      }
      const names =
        infoTable === "messages" || infoTable === "sessions"
          ? columns[infoTable]
          : infoTable && tables.has(infoTable)
            ? agentColumns[infoTable]
            : []
      const rows = names.map((name) => ({ name }))
      let index = -1
      let boundTable = ""
      return {
        bind: vi.fn((values: string[]) => {
          boundTable = values[0] ?? ""
        }),
        step: vi.fn(() => {
          if (tableInfoMatch) {
            index += 1
            return index < rows.length
          }
          return tables.has(boundTable)
        }),
        getAsObject: vi.fn(() => rows[index] ?? {}),
        free: vi.fn()
      }
    })
  }
}

beforeEach(() => {
  ensureMessagesThinkingColumn.mockClear()
  ensureSessionsPinnedColumn.mockClear()
  ensureSessionsSystemPromptColumn.mockClear()
  ensureToolLoopRunsTable.mockClear()
  ensureSessionsTagsColumn.mockClear()
  ensureMessagesReplayArtifactColumn.mockClear()
  ensureMessagesUpdatedAtColumn.mockClear()
  ensureMessagesErrorColumn.mockClear()
  ensurePromptTemplatesTable.mockClear()
  ensureModelPreferencesTable.mockClear()
  ensureTurnRunsTable.mockClear()
  ensureIngestionRunsTable.mockClear()
  ensureModelPullRunsTable.mockClear()
  ensureVectorCleanupReceiptsTable.mockClear()
  rebuildAgentRunsTables.mockClear()
  ensureMessageSearchIndex.mockClear()
  ensureSessionsConnectorSelectionColumn.mockClear()
  ensureSessionsTitleSourceColumn.mockClear()
  ensureSessionsContextOverridesColumn.mockClear()
  agentRunsTablesAreStale.mockReset()
  agentRunsTablesAreStale.mockReturnValue(false)
})

describe("migration-runner", () => {
  it("LATEST_SCHEMA_VERSION is the max migration version", () => {
    const expected = MIGRATIONS.reduce((m, x) => Math.max(m, x.version), 0)
    expect(LATEST_SCHEMA_VERSION).toBe(expected)
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(1)
  })

  it("migration versions are unique and strictly increasing", () => {
    const versions = MIGRATIONS.map((m) => m.version)
    expect(new Set(versions).size).toBe(versions.length)
    const sorted = [...versions].sort((a, b) => a - b)
    expect(versions).toEqual(sorted)
  })

  it("getSchemaVersion reads user_version (default 0)", () => {
    const db = makeDb(0)
    expect(getSchemaVersion(db as never)).toBe(0)
  })

  it("setSchemaVersion stamps the integer version", () => {
    const db = makeDb(0)
    setSchemaVersion(db as never, 3)
    expect(db.run).toHaveBeenCalledWith("PRAGMA user_version = 3")
    expect(getSchemaVersion(db as never)).toBe(3)
  })

  it("upgrades a legacy database (v0) through every migration", () => {
    const db = makeDb(0)
    const applied = runMigrations(db as never)
    expect(applied).toBe(MIGRATIONS.length)
    expect(ensureMessagesThinkingColumn).toHaveBeenCalledTimes(1)
    expect(ensureSessionsPinnedColumn).toHaveBeenCalledTimes(1)
    expect(ensureSessionsSystemPromptColumn).toHaveBeenCalledTimes(1)
    expect(ensureToolLoopRunsTable).toHaveBeenCalledTimes(1)
    expect(ensureSessionsTagsColumn).toHaveBeenCalledTimes(1)
    expect(ensureMessagesReplayArtifactColumn).toHaveBeenCalledTimes(1)
    expect(ensureMessagesErrorColumn).toHaveBeenCalledTimes(1)
    expect(ensurePromptTemplatesTable).toHaveBeenCalledTimes(1)
    expect(ensureTurnRunsTable).toHaveBeenCalledTimes(1)
    expect(ensureIngestionRunsTable).toHaveBeenCalledTimes(1)
    expect(ensureModelPullRunsTable).toHaveBeenCalledTimes(1)
    expect(rebuildAgentRunsTables).toHaveBeenCalledTimes(1)
    expect(ensureSessionsConnectorSelectionColumn).toHaveBeenCalledTimes(1)
    expect(ensureSessionsTitleSourceColumn).toHaveBeenCalledTimes(1)
    expect(ensureSessionsContextOverridesColumn).toHaveBeenCalledTimes(1)
    expect(ensureMessageSearchIndex).toHaveBeenCalledTimes(1)
    expect(getSchemaVersion(db as never)).toBe(LATEST_SCHEMA_VERSION)
  })

  it("rebuilds Agent tables a pre-release build left behind", () => {
    agentRunsTablesAreStale.mockReturnValue(true)
    const db = makeDb(LATEST_SCHEMA_VERSION, {
      agentRunColumns: ["id", "status", "state", "createdAt", "updatedAt"]
    })

    const repaired = repairSchemaDrift(db as never)

    expect(repaired).toBeGreaterThan(0)
    expect(rebuildAgentRunsTables).toHaveBeenCalledTimes(1)
  })

  it("leaves Agent tables alone when their shape is current", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION)

    repairSchemaDrift(db as never)

    expect(rebuildAgentRunsTables).not.toHaveBeenCalled()
  })

  it("only runs migrations above the current version", () => {
    // A database already at v1 should skip v1 and run the later migrations.
    const db = makeDb(1)
    const applied = runMigrations(db as never)
    expect(applied).toBe(MIGRATIONS.filter(({ version }) => version > 1).length)
    expect(ensureMessagesThinkingColumn).not.toHaveBeenCalled()
    expect(ensureSessionsPinnedColumn).toHaveBeenCalledTimes(1)
    expect(ensureSessionsSystemPromptColumn).toHaveBeenCalledTimes(1)
    expect(ensureToolLoopRunsTable).toHaveBeenCalledTimes(1)
    expect(ensureSessionsTagsColumn).toHaveBeenCalledTimes(1)
    expect(ensureMessagesReplayArtifactColumn).toHaveBeenCalledTimes(1)
    expect(ensureMessagesErrorColumn).toHaveBeenCalledTimes(1)
    expect(ensurePromptTemplatesTable).toHaveBeenCalledTimes(1)
    expect(ensureTurnRunsTable).toHaveBeenCalledTimes(1)
    expect(ensureIngestionRunsTable).toHaveBeenCalledTimes(1)
    expect(ensureModelPullRunsTable).toHaveBeenCalledTimes(1)
    expect(rebuildAgentRunsTables).toHaveBeenCalledTimes(1)
    expect(getSchemaVersion(db as never)).toBe(LATEST_SCHEMA_VERSION)
  })

  it("is a no-op for a database already at the latest version", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION)
    const applied = runMigrations(db as never)
    expect(applied).toBe(0)
    expect(ensureMessagesThinkingColumn).not.toHaveBeenCalled()
  })

  it("re-running after an upgrade applies nothing", () => {
    const db = makeDb(0)
    runMigrations(db as never)
    ensureMessagesThinkingColumn.mockClear()
    const applied = runMigrations(db as never)
    expect(applied).toBe(0)
    expect(ensureMessagesThinkingColumn).not.toHaveBeenCalled()
  })

  it("repairs physical schema drift even at the latest recorded version", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION, {
      messages: ["thinking", "updatedAt"],
      sessions: ["pinned", "systemPrompt"],
      tables: []
    })

    const repaired = repairSchemaDrift(db as never)

    expect(repaired).toBe(15)
    expect(ensureSessionsConnectorSelectionColumn).toHaveBeenCalledWith(db)
    expect(ensureSessionsTitleSourceColumn).toHaveBeenCalledWith(db)
    expect(ensureSessionsContextOverridesColumn).toHaveBeenCalledWith(db)
    expect(ensureModelPreferencesTable).toHaveBeenCalledWith(db)
    expect(ensureMessagesReplayArtifactColumn).toHaveBeenCalledWith(db)
    expect(ensureMessagesErrorColumn).toHaveBeenCalledWith(db)
    expect(ensureSessionsTagsColumn).toHaveBeenCalledWith(db)
    expect(ensureToolLoopRunsTable).toHaveBeenCalledWith(db)
    expect(ensurePromptTemplatesTable).toHaveBeenCalledWith(db)
    expect(ensureTurnRunsTable).toHaveBeenCalledWith(db)
    expect(ensureIngestionRunsTable).toHaveBeenCalledWith(db)
    expect(ensureModelPullRunsTable).toHaveBeenCalledWith(db)
    expect(ensureVectorCleanupReceiptsTable).toHaveBeenCalledWith(db)
    expect(rebuildAgentRunsTables).toHaveBeenCalledWith(db)
    expect(ensureAgentRunChatLinkage).toHaveBeenCalledWith(db)
    expect(ensureMessagesThinkingColumn).not.toHaveBeenCalled()
    expect(getSchemaVersion(db as never)).toBe(LATEST_SCHEMA_VERSION)
  })

  it("does not rewrite a complete physical schema", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION)

    expect(repairSchemaDrift(db as never)).toBe(0)
    expect(ensureMessagesThinkingColumn).not.toHaveBeenCalled()
    expect(ensureMessagesReplayArtifactColumn).not.toHaveBeenCalled()
    expect(ensureMessagesErrorColumn).not.toHaveBeenCalled()
    expect(ensureSessionsPinnedColumn).not.toHaveBeenCalled()
    expect(ensureSessionsSystemPromptColumn).not.toHaveBeenCalled()
    expect(ensureSessionsTagsColumn).not.toHaveBeenCalled()
    expect(ensureToolLoopRunsTable).not.toHaveBeenCalled()
    expect(ensurePromptTemplatesTable).not.toHaveBeenCalled()
    expect(ensureModelPreferencesTable).not.toHaveBeenCalled()
    expect(ensureIngestionRunsTable).not.toHaveBeenCalled()
    expect(ensureModelPullRunsTable).not.toHaveBeenCalled()
    expect(ensureVectorCleanupReceiptsTable).not.toHaveBeenCalled()
    expect(rebuildAgentRunsTables).not.toHaveBeenCalled()
    expect(ensureAgentRunChatLinkage).not.toHaveBeenCalled()
  })

  it("ensures the linkage indexes on every open", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION)

    expect(repairSchemaDrift(db as never)).toBe(0)
    expect(ensureAgentRunLinkageIndexes).toHaveBeenCalledTimes(1)
  })

  /**
   * The legacy backend saves its image only when something was repaired. An
   * index created and not counted is rebuilt in memory on every open.
   */
  it("builds a missing message search index and counts it for the legacy save", () => {
    ensureMessageSearchIndex.mockReturnValueOnce("created")
    const db = makeDb(LATEST_SCHEMA_VERSION)

    expect(repairSchemaDrift(db as never)).toBe(1)
    expect(ensureMessageSearchIndex).toHaveBeenCalledWith(db)
  })

  it("does not count an unavailable search index as drift", () => {
    ensureMessageSearchIndex.mockReturnValueOnce("unavailable")
    const db = makeDb(LATEST_SCHEMA_VERSION)

    expect(repairSchemaDrift(db as never)).toBe(0)
  })

  it("counts an index it had to create as a repair", () => {
    ensureAgentRunLinkageIndexes.mockReturnValueOnce(2)
    const db = makeDb(LATEST_SCHEMA_VERSION)

    expect(repairSchemaDrift(db as never)).toBe(2)
  })

  /**
   * A rebuilt Agent table is created at the shape migration 17 shipped, while
   * `user_version` already says 18 — so nothing would ever add the linkage
   * columns and every query naming them would answer `no such column`.
   */
  /**
   * A profile missing only one linkage column reported itself current and then
   * answered `no such column` to every query the repository ships.
   */
  it("repairs an Agent table missing any one linkage column", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION, {
      agentRunColumns: [
        "id",
        "status",
        "checkpoint",
        "createdAt",
        "updatedAt",
        "sessionId",
        "requestMessageId",
        "parentRunId"
      ]
    })

    repairSchemaDrift(db as never)

    expect(ensureAgentRunChatLinkage).toHaveBeenCalledWith(db)
  })

  it("repairs messages missing only the handoff column", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION, {
      messages: [
        "thinking",
        "replayArtifact",
        "updatedAt",
        "error",
        "agentRunId"
      ]
    })

    repairSchemaDrift(db as never)

    expect(ensureAgentRunChatLinkage).toHaveBeenCalledWith(db)
  })

  it("carries a rebuilt Agent table up to the current shape", () => {
    const db = makeDb(LATEST_SCHEMA_VERSION, {
      agentRunColumns: ["id", "state"]
    })
    agentRunsTablesAreStale.mockReturnValueOnce(true)

    repairSchemaDrift(db as never)

    expect(rebuildAgentRunsTables).toHaveBeenCalledWith(db)
    expect(ensureAgentRunChatLinkage).toHaveBeenCalledWith(db)
  })
})
