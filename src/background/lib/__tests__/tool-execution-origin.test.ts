import { beforeEach, describe, expect, it, vi } from "vitest"

const grantStore = vi.hoisted(() => new Map<string, unknown>())

vi.mock("@/lib/plasmo-global-storage", () => ({
  getPlasmoStoredValue: vi.fn(async (key: string) => grantStore.get(key)),
  setPlasmoStoredValue: vi.fn(async (key: string, value: unknown) => {
    grantStore.set(key, value)
  })
}))

import { ToolRegistry } from "@/lib/tools"
import { addAlwaysGrant } from "@/lib/tools/approval/approval-grants"
import type { ToolContext, ToolDefinition, ToolResult } from "@/lib/tools/types"
import { prepareToolCall, runPreparedToolCall } from "../tool-execution"
import { addSessionGrant, clearSessionGrants } from "../tool-session-grants"

const registryWith = (definition: ToolDefinition) => {
  const reg = new ToolRegistry()
  reg.register({
    id: "test",
    listTools: () => [definition],
    callTool: async (): Promise<ToolResult> => ({ content: "ok" })
  })
  return reg
}

const scopedDef = (
  resolver: ToolDefinition["grantScopeResolver"]
): ToolDefinition => ({
  name: "site_tool",
  description: "",
  parameters: { type: "object", properties: {} },
  risk: "high",
  grantScopeResolver: resolver
})

const call = { id: "c1", name: "site_tool", arguments: {} }

describe("prepareToolCall origin scoping", () => {
  beforeEach(async () => {
    grantStore.clear()
    await clearSessionGrants()
  })

  it("resolves the origin from the definition and records it on the run", async () => {
    const registry = registryWith(scopedDef(() => "https://github.com"))
    const prepared = await prepareToolCall(registry, call, undefined, {
      sessionId: "s1"
    })

    expect(prepared.origin).toBe("https://github.com")
    expect(prepared.originScoped).toBe(true)
    expect(prepared.run.origin).toBe("https://github.com")
    expect(prepared.requiresConfirmation).toBe(true)
  })

  it("honors a grant persisted for the same origin", async () => {
    await addAlwaysGrant("site_tool", "https://github.com")
    const registry = registryWith(scopedDef(() => "https://github.com"))

    const prepared = await prepareToolCall(registry, call, undefined, {
      sessionId: "s1"
    })
    expect(prepared.requiresConfirmation).toBe(false)
  })

  it("ignores persisted and earlier-session grants after untrusted input", async () => {
    await addAlwaysGrant("site_tool", "https://github.com")
    await addSessionGrant("s1", "site_tool", {
      origin: "https://github.com",
      taintGeneration: 0
    })
    const registry = registryWith(scopedDef(() => "https://github.com"))

    const prepared = await prepareToolCall(registry, call, undefined, {
      sessionId: "s1",
      taintGeneration: 1
    })

    expect(prepared.run.taintGeneration).toBe(1)
    expect(prepared.requiresConfirmation).toBe(true)
  })

  it("ignores a legacy wildcard grant for an origin-scoped tool", async () => {
    await addAlwaysGrant("site_tool") // wildcard "*"
    const registry = registryWith(scopedDef(() => "https://github.com"))

    const prepared = await prepareToolCall(registry, call, undefined, {
      sessionId: "s1"
    })
    expect(prepared.requiresConfirmation).toBe(true)
  })

  it("ignores a grant for a different origin", async () => {
    await addAlwaysGrant("site_tool", "https://github.com")
    await addSessionGrant("s1", "site_tool", { origin: "https://github.com" })
    const registry = registryWith(scopedDef(() => "https://evil.example"))

    const prepared = await prepareToolCall(registry, call, undefined, {
      sessionId: "s1"
    })
    expect(prepared.requiresConfirmation).toBe(true)
  })

  it("fails closed when the resolver throws or returns nothing", async () => {
    await addAlwaysGrant("site_tool") // wildcard must not apply either way
    for (const resolver of [
      () => {
        throw new Error("no tab")
      },
      () => undefined
    ] as const) {
      const registry = registryWith(scopedDef(resolver))
      const prepared = await prepareToolCall(registry, call, undefined, {
        sessionId: "s1"
      })
      expect(prepared.origin).toBeUndefined()
      expect(prepared.originScoped).toBe(true)
      expect(prepared.requiresConfirmation).toBe(true)
    }
  })

  it("hands the tool the origin its grant was resolved against", async () => {
    await addAlwaysGrant("site_tool", "https://github.com")
    const seen: ToolContext[] = []
    const reg = new ToolRegistry()
    reg.register({
      id: "test",
      listTools: () => [scopedDef(() => "https://github.com")],
      callTool: async (_name, _args, ctx): Promise<ToolResult> => {
        seen.push(ctx)
        return { content: "ok" }
      }
    })

    const prepared = await prepareToolCall(reg, call, undefined, {
      sessionId: "s1"
    })
    expect(prepared.requiresConfirmation).toBe(false)
    await runPreparedToolCall(prepared, reg, { sessionId: "s1" })

    // The tool re-verifies its actual target against this approved origin.
    expect(seen[0]?.approvedOrigin).toBe("https://github.com")
  })

  it("keeps wildcard semantics for tools without a resolver", async () => {
    const definition: ToolDefinition = {
      name: "site_tool",
      description: "",
      parameters: { type: "object", properties: {} },
      risk: "high"
    }
    await addAlwaysGrant("site_tool")

    const prepared = await prepareToolCall(
      registryWith(definition),
      call,
      undefined,
      { sessionId: "s1" }
    )
    expect(prepared.originScoped).toBe(false)
    expect(prepared.requiresConfirmation).toBe(false)
  })
})

describe("a call's own confirmation demand", () => {
  beforeEach(async () => {
    grantStore.clear()
    await clearSessionGrants()
  })

  const demanding = (
    confirmation: ToolDefinition["confirmation"],
    risk: ToolDefinition["risk"] = "medium"
  ): ToolDefinition => ({
    ...scopedDef(() => "https://github.com"),
    risk,
    confirmation
  })

  it("asks despite a grant when the call demands it, and shows what it said", async () => {
    await addSessionGrant("s1", "site_tool", {
      origin: "https://github.com",
      taintGeneration: 0
    })
    const registry = registryWith(
      demanding(() => ({
        always: true,
        summary: "Open the pricing page",
        notes: ["review.page"]
      }))
    )

    const prepared = await prepareToolCall(registry, call, undefined, {
      sessionId: "s1"
    })

    expect(prepared.requiresConfirmation).toBe(true)
    expect(prepared.run.confirmationSummary).toBe("Open the pricing page")
    expect(prepared.run.confirmationNotes).toEqual(["review.page"])
  })

  it("lets the grant stand when the call does not demand more", async () => {
    await addSessionGrant("s1", "site_tool", {
      origin: "https://github.com",
      taintGeneration: 0
    })
    const registry = registryWith(demanding(() => ({ always: false })))

    const prepared = await prepareToolCall(registry, call, undefined, {
      sessionId: "s1"
    })

    expect(prepared.requiresConfirmation).toBe(false)
  })

  it("never asks about a low-risk call because of a demand", async () => {
    const confirmation = vi.fn(() => ({ always: true }))
    const registry = registryWith(demanding(confirmation, "low"))

    const prepared = await prepareToolCall(registry, call)

    expect(prepared.requiresConfirmation).toBe(false)
    expect(confirmation).not.toHaveBeenCalled()
  })

  it("tells the tool the user approved this very call", async () => {
    const seen: ToolContext[] = []
    const reg = new ToolRegistry()
    const definition = demanding(() => ({
      always: true,
      notes: ["review.routine"]
    }))
    reg.register({
      id: "test",
      listTools: () => [definition],
      callTool: async (_name, _args, ctx): Promise<ToolResult> => {
        seen.push(ctx)
        return { content: "ok" }
      }
    })
    const prepared = await prepareToolCall(reg, call, undefined, {
      sessionId: "s1"
    })
    const confirmations = await import("../tool-confirmation-registry")
    const running = runPreparedToolCall(prepared, reg, { sessionId: "s1" })
    confirmations.resolveToolConfirmation("c1", true)
    await running

    expect(seen[0]?.userConfirmed).toBe(true)
    expect(seen[0]?.confirmedNotes).toEqual(["review.routine"])
    expect(seen[0]?.toolCallId).toBe("c1")
  })

  it("marks a declined call so it does not count as having run", async () => {
    let called = false
    const reg = new ToolRegistry()
    const definition = demanding(() => ({ always: true }))
    reg.register({
      id: "test",
      listTools: () => [definition],
      callTool: async (): Promise<ToolResult> => {
        called = true
        return { content: "ok" }
      }
    })
    const prepared = await prepareToolCall(reg, call, undefined, {
      sessionId: "s1"
    })
    const confirmations = await import("../tool-confirmation-registry")
    const running = runPreparedToolCall(prepared, reg, { sessionId: "s1" })
    confirmations.resolveToolConfirmation("c1", false)
    await running

    expect(called).toBe(false)
    expect(prepared.run.status).toBe("error")
    expect(prepared.run.declined).toBe(true)

    // A later call reusing the same run id that the user approves did run.
    const again = runPreparedToolCall(prepared, reg, { sessionId: "s1" })
    confirmations.resolveToolConfirmation("c1", true)
    await again

    expect(called).toBe(true)
    expect(prepared.run.status).toBe("done")
    expect(prepared.run.declined).toBeUndefined()

    // A refused repeat under that id must not hide that the tool already ran.
    const refused = runPreparedToolCall(prepared, reg, { sessionId: "s1" })
    confirmations.resolveToolConfirmation("c1", false)
    await refused
    expect(prepared.run).toMatchObject({ declined: true, executed: true })
  })
})

describe("a call the worker may die in", () => {
  const setup = async (risk: ToolDefinition["risk"], repeatable?: boolean) => {
    const order: string[] = []
    const reg = new ToolRegistry()
    reg.register({
      id: "test",
      listTools: () => [{ ...scopedDef(undefined), risk, repeatable }],
      callTool: async (): Promise<ToolResult> => {
        order.push("ran")
        return { content: "ok" }
      }
    })
    await addSessionGrant("s1", "site_tool", { taintGeneration: 0 })
    const prepared = await prepareToolCall(reg, call, undefined, {
      sessionId: "s1"
    })
    const run = () =>
      runPreparedToolCall(
        prepared,
        reg,
        { sessionId: "s1" },
        undefined,
        undefined,
        undefined,
        async () => {
          order.push(`saved:${prepared.run.executed}`)
        }
      )
    return { order, prepared, run }
  }

  it("is saved as begun before it can do anything", async () => {
    const { order, run } = await setup("medium")
    await run()
    expect(order).toEqual(["saved:true", "ran"])
  })

  it("is not run a second time after a restart, and says so", async () => {
    const { order, prepared, run } = await setup("medium")
    prepared.interrupted = true
    const { result } = await run()
    expect(order).toEqual([])
    expect(result).toMatchObject({
      isError: true,
      content: expect.stringContaining("may already have run")
    })
    expect(prepared.run).toMatchObject({ status: "error", executed: true })
  })

  it.each([
    ["only reads", "low", undefined],
    ["can be repeated", "medium", true]
  ] as const)("runs again when it %s", async (_what, risk, repeatable) => {
    const { order, prepared, run } = await setup(risk, repeatable)
    prepared.interrupted = true
    await run()
    expect(order).toEqual(["ran"])
  })
})

describe("a tool whose chat grant is the chat itself", () => {
  beforeEach(async () => {
    grantStore.clear()
    await clearSessionGrants()
  })

  const chatTool = (
    confirmation?: ToolDefinition["confirmation"]
  ): ToolDefinition => ({
    ...scopedDef(() => "https://other.example"),
    sessionGrantScope: "chat",
    ...(confirmation ? { confirmation } : {})
  })

  it("is covered on a new site and after a page read once allowed for the chat", async () => {
    await addSessionGrant("s1", "site_tool", { chat: true })
    const prepared = await prepareToolCall(
      registryWith(chatTool()),
      call,
      undefined,
      { sessionId: "s1", taintGeneration: 2 }
    )
    expect(prepared.requiresConfirmation).toBe(false)
    expect(prepared.chatScopedGrant).toBe(true)
  })

  it("still asks when the call demands it", async () => {
    await addSessionGrant("s1", "site_tool", { chat: true })
    const prepared = await prepareToolCall(
      registryWith(chatTool(() => ({ always: true }))),
      call,
      undefined,
      { sessionId: "s1" }
    )
    expect(prepared.requiresConfirmation).toBe(true)
  })
})

describe("connector scope in the tool loop", () => {
  const connectorDef: ToolDefinition = {
    name: "mail_send",
    description: "",
    parameters: { type: "object", properties: {} },
    risk: "high",
    connectorId: "c_mail"
  }

  it("treats a switched-off connector's tool as unknown: no approval prompt, no run", async () => {
    const callTool = vi.fn(async (): Promise<ToolResult> => ({
      content: "ran"
    }))
    const registry = new ToolRegistry()
    registry.register({
      id: "connectors",
      listTools: () => [connectorDef],
      callTool
    })
    const ctx: ToolContext = {
      sessionId: "s1",
      disabledConnectorIds: ["c_mail"]
    }
    const forged = { id: "c1", name: "mail_send", arguments: {} }

    const prepared = await prepareToolCall(registry, forged, undefined, ctx)
    expect(prepared.requiresConfirmation).toBe(false)
    expect((await registry.call("mail_send", {}, ctx)).isError).toBe(true)
    expect(callTool).not.toHaveBeenCalled()

    const allowed = await prepareToolCall(registry, forged, undefined, {
      sessionId: "s1"
    })
    expect(allowed.requiresConfirmation).toBe(true)
  })
})
