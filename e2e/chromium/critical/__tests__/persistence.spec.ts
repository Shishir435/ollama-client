import { mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { resolve } from "node:path"
import { expect, test } from "../../fixtures/extension"
import {
  openPersistenceVerifyPage,
  waitForOpfsMarker
} from "../../fixtures/persistence"

interface Counts {
  sessions: number
  messages: number
  /** Row counts for every durable table, which is what the migration verifies.
   * Matched with toMatchObject so a new table does not fail these assertions on
   * its way in. */
  tables: Record<string, number>
}

const startFakeOllama = async () => {
  const promptCalls = new Map<string, number>()
  const providerPrompts: string[] = []
  let providerFinishedAt = 0
  const runtimeSignatures: Array<{
    keepAlive?: string | number
    model: string
    numBatch?: number
    numCtx?: number
    numGpu?: number
    numThread?: number
  }> = []
  const readBody = (request: import("node:http").IncomingMessage) =>
    new Promise<string>((resolve) => {
      let body = ""
      request.setEncoding("utf8")
      request.on("data", (chunk) => {
        body += chunk
      })
      request.on("end", () => resolve(body))
    })
  const line = (value: unknown) => `${JSON.stringify(value)}\n`
  /** A hung branch schedules a response the test never waits for. Tracked so
   * close() drops the handle instead of holding the event loop for 30s. */
  const pending = new Set<ReturnType<typeof setTimeout>>()
  const stallThenEnd = (
    response: import("node:http").ServerResponse,
    tail: string
  ) => {
    const timer = setTimeout(() => {
      pending.delete(timer)
      if (!response.destroyed) response.end(tail)
    }, 30_000)
    pending.add(timer)
  }
  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*")
    response.setHeader("Content-Type", "application/json")
    if (request.url === "/") {
      response.setHeader("Content-Type", "text/html")
      response.end("<!doctype html><title>fake provider</title>")
      return
    }
    if (request.url === "/api/tags") {
      response.end(
        JSON.stringify({
          models: [
            {
              name: "verify-model",
              model: "verify-model",
              modified_at: new Date(0).toISOString(),
              size: 1,
              digest: "verify",
              details: { family: "verify", families: ["verify"] }
            }
          ]
        })
      )
      return
    }
    if (request.url === "/api/show") {
      response.end(
        JSON.stringify({
          capabilities: ["completion", "tools"],
          details: { family: "verify" }
        })
      )
      return
    }
    if (request.url === "/api/chat") {
      const body = JSON.parse(await readBody(request)) as {
        keep_alive?: string | number
        model?: string
        messages?: Array<{ role?: string; content?: string }>
        options?: {
          num_batch?: number
          num_ctx?: number
          num_gpu?: number
          num_thread?: number
        }
      }
      providerPrompts.push(JSON.stringify(body.messages ?? []))
      runtimeSignatures.push({
        model: body.model ?? "",
        keepAlive: body.keep_alive,
        numCtx: body.options?.num_ctx,
        numThread: body.options?.num_thread,
        numGpu: body.options?.num_gpu,
        numBatch: body.options?.num_batch
      })
      /** Per-turn runtime context rides on the user message; key by what the user typed. */
      const userPrompt = (
        [...(body.messages ?? [])]
          .reverse()
          .find((message) => message.role === "user")?.content ?? ""
      ).replace(/\n\n<runtime_context>[\s\S]*<\/runtime_context>$/, "")
      const call = (promptCalls.get(userPrompt) ?? 0) + 1
      promptCalls.set(userPrompt, call)
      response.setHeader("Content-Type", "application/x-ndjson")

      if (userPrompt.includes("stream measurement")) {
        let sent = 0
        const send = () => {
          if (response.destroyed) return
          response.write(
            line({ message: { content: "synthetic token " }, done: false })
          )
          sent++
          if (sent < 1000) {
            const timer = setTimeout(() => {
              pending.delete(timer)
              send()
            }, 2)
            pending.add(timer)
          } else {
            providerFinishedAt = Date.now()
            response.end(line({ message: { content: "" }, done: true }))
          }
        }
        send()
        return
      }
      if (userPrompt.includes("approval e2e")) {
        if (body.messages?.some((message) => message.role === "tool")) {
          response.end(
            line({
              message: { content: "approved after restart" },
              done: false
            }) + line({ message: { content: "" }, done: true })
          )
        } else {
          response.end(
            line({
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "approval-call",
                    function: {
                      name: "schedule_reminder",
                      arguments: {
                        message: "E2E reminder",
                        delay_minutes: 60
                      }
                    }
                  }
                ]
              },
              done: false
            }) + line({ message: { content: "" }, done: true })
          )
        }
        return
      }

      if (userPrompt.includes("restart e2e") && call === 1) {
        response.write(
          line({ message: { content: "before-restart " }, done: false })
        )
        stallThenEnd(
          response,
          line({ message: { content: "stale" }, done: true })
        )
        return
      }

      if (userPrompt.includes("stop e2e")) {
        response.write(line({ message: { content: "partial" }, done: false }))
        stallThenEnd(
          response,
          line({ message: { content: "late" }, done: true })
        )
        return
      }

      response.end(
        line({ message: { content: "recovered" }, done: false }) +
          line({ message: { content: "" }, done: true })
      )
      return
    }
    response.statusCode = 404
    response.end(JSON.stringify({ error: "not found" }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    providerPrompts,
    providerFinishedAt: () => providerFinishedAt,
    callsFor: (prompt: string) => promptCalls.get(prompt) ?? 0,
    runtimeSignaturesFor: (model: string) =>
      runtimeSignatures.filter((signature) => signature.model === model),
    close: () =>
      new Promise<void>((resolve) => {
        for (const timer of pending) clearTimeout(timer)
        pending.clear()
        server.close(() => resolve())
        server.closeAllConnections()
      })
  }
}

test("@critical fresh OPFS profile survives a browser restart", async ({
  extension
}) => {
  let { page, call } = await openPersistenceVerifyPage(extension)
  await waitForOpfsMarker(call)
  expect((await call("counts")) as Counts).toMatchObject({
    sessions: 0,
    messages: 0
  })

  await call("appendViaFacade", "fresh-profile", 2)
  expect((await call("counts")) as Counts).toMatchObject({
    sessions: 1,
    messages: 2
  })

  await page.close()
  await extension.restart()
  ;({ page, call } = await openPersistenceVerifyPage(extension))
  await waitForOpfsMarker(call)
  expect((await call("counts")) as Counts).toMatchObject({
    sessions: 1,
    messages: 2
  })
  await page.close()
})

test("@critical RAG rewrite preserves Ollama runtime options before chat", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const fakeOllama = await startFakeOllama()
  try {
    const { page, call } = await openPersistenceVerifyPage(extension)
    await waitForOpfsMarker(call)
    await call("configureFakeOllama", fakeOllama.baseUrl)
    await call("buildConfiguredRagContext", "verify-runtime-config")

    const assistantMessageId = (await call(
      "startDurableTurn",
      "verify-runtime-config-turn",
      "runtime consistency e2e"
    )) as number
    await expect
      .poll(
        () =>
          call(
            "durableTurnResult",
            "verify-runtime-config-turn",
            assistantMessageId
          ),
        { timeout: 30_000 }
      )
      .toEqual({ status: "completed", content: "recovered", done: true })

    await expect
      .poll(() => fakeOllama.runtimeSignaturesFor("verify-model"))
      .toHaveLength(2)
    expect(fakeOllama.runtimeSignaturesFor("verify-model")).toEqual([
      {
        model: "verify-model",
        keepAlive: "15m",
        numCtx: 8192,
        numThread: 8,
        numGpu: 20,
        numBatch: 256
      },
      {
        model: "verify-model",
        keepAlive: "15m",
        numCtx: 8192,
        numThread: 8,
        numGpu: 20,
        numBatch: 256
      }
    ])
    await page.close()
  } finally {
    await fakeOllama.close()
  }
})

test("@critical a generating turn completes after browser restart", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const fakeOllama = await startFakeOllama()
  try {
    let { page, call } = await openPersistenceVerifyPage(extension)
    await waitForOpfsMarker(call)
    await call("configureFakeOllama", fakeOllama.baseUrl)
    const assistantMessageId = (await call(
      "seedGeneratingTurn",
      "verify-restart-turn"
    )) as number

    await page.close()
    await extension.restart()
    ;({ page, call } = await openPersistenceVerifyPage(extension))
    await waitForOpfsMarker(call)

    await expect
      .poll(
        () =>
          call("durableTurnResult", "verify-restart-turn", assistantMessageId),
        { timeout: 30_000 }
      )
      .toEqual({ status: "completed", content: "recovered", done: true })
    await page.close()
  } finally {
    await fakeOllama.close()
  }
})

test("@critical durable fake-provider chat resumes once after restart", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const fakeOllama = await startFakeOllama()
  const turnId = "verify-live-restart"
  const prompt = "restart e2e"
  try {
    let { page, call } = await openPersistenceVerifyPage(extension)
    await waitForOpfsMarker(call)
    await call("configureFakeOllama", fakeOllama.baseUrl)
    const assistantMessageId = (await call(
      "startDurableTurn",
      turnId,
      prompt
    )) as number

    await expect
      .poll(() => call("durableTurnResult", turnId, assistantMessageId))
      .toMatchObject({ status: "generating", content: "before-restart " })

    await page.close()
    await extension.restart()
    ;({ page, call } = await openPersistenceVerifyPage(extension))
    await expect
      .poll(() => call("durableTurnResult", turnId, assistantMessageId), {
        timeout: 30_000
      })
      .toEqual({ status: "completed", content: "recovered", done: true })
    expect(fakeOllama.callsFor(prompt)).toBe(2)
    await page.close()
  } finally {
    await fakeOllama.close()
  }
})

test("@critical reconnect then stop records cancellation", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const fakeOllama = await startFakeOllama()
  const turnId = "verify-reconnect-stop"
  try {
    const { page, call } = await openPersistenceVerifyPage(extension)
    await waitForOpfsMarker(call)
    await call("configureFakeOllama", fakeOllama.baseUrl)
    const assistantMessageId = (await call(
      "startDurableTurn",
      turnId,
      "stop e2e"
    )) as number
    await expect
      .poll(() => call("durableTurnResult", turnId, assistantMessageId))
      .toMatchObject({ status: "generating", content: "partial" })

    await call("reconnectTurn", turnId)
    await expect
      .poll(() => call("turnEventTypes", turnId))
      .toContain("stream_snapshot")
    await call("stopTurn", turnId)
    await expect
      .poll(() => call("durableTurnResult", turnId, assistantMessageId))
      .toMatchObject({ status: "cancelled", done: true })
    await page.close()
  } finally {
    await fakeOllama.close()
  }
})

test("@critical tool approval checkpoint survives restart", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const fakeOllama = await startFakeOllama()
  const turnId = "verify-approval-restart"
  try {
    let { page, call } = await openPersistenceVerifyPage(extension)
    await waitForOpfsMarker(call)
    await call("configureFakeOllama", fakeOllama.baseUrl)
    const assistantMessageId = (await call(
      "startDurableTurn",
      turnId,
      "approval e2e"
    )) as number
    await expect
      .poll(() => call("toolLoopResult", turnId))
      .toMatchObject({
        status: "awaiting-confirmation",
        callId: expect.any(String)
      })
    /** Its own id: a model may send the same call id twice. */
    const { callId } = (await call("toolLoopResult", turnId)) as {
      callId: string
    }
    expect(callId).not.toBe("approval-call")

    await page.close()
    await extension.restart()
    ;({ page, call } = await openPersistenceVerifyPage(extension))
    await expect
      .poll(() => call("toolLoopResult", turnId))
      .toMatchObject({ status: "awaiting-confirmation", callId })
    await call("confirmTool", callId, true)
    await expect
      .poll(() => call("durableTurnResult", turnId, assistantMessageId), {
        timeout: 30_000
      })
      .toEqual({
        status: "completed",
        content: "approved after restart",
        done: true
      })
    await page.close()
  } finally {
    await fakeOllama.close()
  }
})

test("@critical settings RPC rejects malformed and content-script calls", async ({
  extension
}) => {
  const fakeOllama = await startFakeOllama()
  try {
    const { page, call } = await openPersistenceVerifyPage(extension)
    await waitForOpfsMarker(call)
    await expect(call("malformedSettingsRpc")).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_request", status: 400 }
    })
    await expect(
      call("contentScriptSettingsRpc", fakeOllama.baseUrl)
    ).resolves.toMatchObject({
      success: false,
      error: { status: 403 }
    })
    await page.close()
  } finally {
    await fakeOllama.close()
  }
})

test("@critical sql.js migration is durable, idempotent, and preserves source", async ({
  extension
}) => {
  test.setTimeout(120_000)
  const fixtureSessions = 40
  const fixtureMessages = 800

  let { page, call } = await openPersistenceVerifyPage(extension)
  await waitForOpfsMarker(call)
  const seeded = (await call(
    "seedLegacyBlob",
    fixtureSessions,
    fixtureMessages
  )) as {
    sessions: number
    messages: number
    blobBytes: number
    tables: Record<string, number>
  }
  const sourceDigest = (await call("readLegacyBlobDigest")) as string
  await call("clearMarker")

  await page.close()
  await extension.restart()
  ;({ page, call } = await openPersistenceVerifyPage(extension))
  const migratedMarker = await waitForOpfsMarker(call)

  expect(migratedMarker.sourceCounts).toEqual({
    sessions: fixtureSessions,
    messages: fixtureMessages
  })
  const migratedCounts = (await call("counts")) as Counts
  expect(migratedCounts).toMatchObject({
    sessions: fixtureSessions,
    messages: fixtureMessages
  })
  // Every table the blob populated, not just the two the chat list reads.
  expect(migratedCounts.tables).toMatchObject(seeded.tables)
  expect(
    (await call("migrationReceipt")) as { outcome?: string }
  ).toMatchObject({ outcome: "migrated" })
  expect(await call("readLegacyBlobLength")).toBe(seeded.blobBytes)
  expect(await call("readLegacyBlobDigest")).toBe(sourceDigest)

  await page.close()
  await extension.restart()
  ;({ page, call } = await openPersistenceVerifyPage(extension))
  await waitForOpfsMarker(call)
  expect((await call("counts")) as Counts).toMatchObject({
    sessions: fixtureSessions,
    messages: fixtureMessages
  })

  await call("appendViaFacade", "post-migration", 2)
  await page.close()
  await extension.restart()
  ;({ page, call } = await openPersistenceVerifyPage(extension))
  expect((await call("counts")) as Counts).toMatchObject({
    sessions: fixtureSessions + 1,
    messages: fixtureMessages + 2
  })
  expect(await call("readLegacyBlobDigest")).toBe(sourceDigest)

  const exportInfo = (await call("exportInfo")) as {
    byteLength: number
    magic: string
  }
  expect(exportInfo.byteLength).toBeGreaterThan(0)
  expect(exportInfo.magic).toBe("SQLite format 3")
  await page.close()
})

test("@critical packaged MiniLM retrieval quality and evidence isolation", async ({
  extension
}, testInfo) => {
  test.setTimeout(180_000)
  const { page, call } = await openPersistenceVerifyPage(extension)
  await waitForOpfsMarker(call)
  const result = (await call("retrievalQuality")) as {
    passed: number
    total: number
  }
  mkdirSync(resolve("artifacts/retrieval"), { recursive: true })
  writeFileSync(
    resolve("artifacts/retrieval/quality.json"),
    JSON.stringify(result, null, 2)
  )
  expect(result.passed).toBe(result.total)
  expect(result.total).toBeGreaterThanOrEqual(19)
  await testInfo.attach("retrieval-quality.json", {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json"
  })
  await page.close()
})

test("@critical durable provider receives every cited source and batches streaming writes", async ({
  extension
}, testInfo) => {
  test.setTimeout(120_000)
  const fake = await startFakeOllama()
  try {
    const { page, call } = await openPersistenceVerifyPage(extension)
    await waitForOpfsMarker(call)
    await call("configureFakeOllama", fake.baseUrl)
    const files = await call("seedRetrievalTurn")
    const measurements = []
    for (let sample = 0; sample < 3; sample++) {
      const id = `retrieval-stream-${sample}`
      await call("beginStreamMeasurement")
      const assistantId = await call(
        "startDurableTurn",
        id,
        "stream measurement: How many days does Cobalt retain backups?",
        "ollama",
        files
      )
      await expect
        .poll(() => call("durableTurnResult", id, assistantId), {
          timeout: 30_000,
          intervals: [25]
        })
        .toMatchObject({ status: "completed", done: true })
      const observedCompletedAt = Date.now()
      const receipt = (await call("turnReceipt", id)) as {
        sources: Array<{ excerpt: string }>
      }
      const providerPrompt = fake.providerPrompts.at(-1) ?? ""
      expect(receipt.sources.length).toBeGreaterThan(0)
      for (const source of receipt.sources)
        expect(providerPrompt).toContain(
          JSON.stringify(source.excerpt).slice(1, -1)
        )
      const result = (await call("endStreamMeasurement", id)) as {
        assistantUpdates: number
        observerWireBytes: number
      }
      expect(result.assistantUpdates).toBeGreaterThan(0)
      expect(result.assistantUpdates).toBeLessThan(50)
      expect(result.observerWireBytes).toBeGreaterThan(0)
      measurements.push({
        ...result,
        providerTokens: 1000,
        generatedChars: 16000,
        providerEndToObservedCompletedMs:
          observedCompletedAt - fake.providerFinishedAt(),
        citedSources: receipt.sources.length
      })
    }
    const report = {
      environment:
        "Chromium extension, production sqlite-wasm OPFS and real runtime port; local deterministic provider",
      measurements,
      limits:
        "SQLite trigger counts assistant UPDATE statements, not physical VFS writes; observer bytes are UTF-8 JSON bytes received by one port, not IPC framing or all listeners. Completion observation includes up to 25ms polling plus RPC time."
    }
    mkdirSync(resolve("artifacts/retrieval"), { recursive: true })
    writeFileSync(
      resolve("artifacts/retrieval/streaming.json"),
      JSON.stringify(report, null, 2)
    )
    await testInfo.attach("streaming.json", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json"
    })
    await page.close()
  } finally {
    await fake.close()
  }
})

test("@critical image-heavy history and large backup round trip through OPFS owner", async ({
  extension
}, testInfo) => {
  test.setTimeout(180_000)
  const { page, call } = await openPersistenceVerifyPage(extension)
  await waitForOpfsMarker(call)
  const started = Date.now()
  const result = (await call("largePayloadRoundTrip")) as {
    restored: boolean
    imageBytes: number
    backupBytes: number
  }
  expect(result.restored).toBe(true)
  expect(result.imageBytes).toBe(36 * 1536 * 1024)
  expect(result.backupBytes).toBeGreaterThan(result.imageBytes)
  const roundTripMs = Date.now() - started
  const panel = await extension.context.newPage()
  const openedAt = Date.now()
  await panel.goto(`chrome-extension://${extension.extensionId}/sidepanel.html`)
  await expect(panel.getByText("Images", { exact: true })).toBeVisible({
    timeout: 30_000
  })
  const report = {
    ...result,
    elapsedMs: roundTripMs,
    openChatMs: Date.now() - openedAt,
    environment:
      "production OPFS repository/owner transport and sidepanel opening; synthetic image bytes, no valid-image decoding claim"
  }
  await panel.close()
  mkdirSync(resolve("artifacts/retrieval"), { recursive: true })
  writeFileSync(
    resolve("artifacts/retrieval/images.json"),
    JSON.stringify(report, null, 2)
  )
  await testInfo.attach("images.json", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json"
  })
  await page.close()
})
