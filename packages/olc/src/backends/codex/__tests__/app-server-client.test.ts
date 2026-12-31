import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { expect, it, vi } from "vitest"

const children = vi.hoisted(() => ({ next: undefined as unknown }))
vi.mock("node:child_process", () => ({ spawn: () => children.next }))

import { CodexAppServerClient } from "../app-server-client.js"

it("outlives an app-server that stops during a tool call", async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null,
    kill: vi.fn()
  })
  children.next = child
  stdin.on("data", (data) => {
    const { id, method } = JSON.parse(String(data).split("\n")[0] as string)
    if (method === "initialize")
      stdout.write(`${JSON.stringify({ id, result: {} })}\n`)
  })
  const log = vi.fn()
  const client = new CodexAppServerClient({
    executable: "codex",
    cwd: "/",
    log,
    requestTimeoutMs: 1_000
  })
  await client.start()

  let answer!: (value: unknown) => void
  const handler = vi.fn(() => new Promise((resolve) => (answer = resolve)))
  client.setServerRequestHandler(handler as never)
  stdout.write(`${JSON.stringify({ id: 7, method: "item/tool/call" })}\n`)
  await vi.waitFor(() => expect(handler).toHaveBeenCalled())

  /** An unhandled rejection here fails the run, as it used to stop olc. */
  child.exitCode = 1
  child.emit("exit", 1, null)
  answer({ ok: true })
  await vi.waitFor(() =>
    expect(log).toHaveBeenCalledWith(
      "Codex app-server left before its request was answered",
      { method: "item/tool/call" }
    )
  )
})
