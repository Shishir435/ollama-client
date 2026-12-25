// @vitest-environment node
import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  readFile: vi.fn(),
  access: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  spawn: vi.fn(),
  delay: vi.fn()
}))
vi.mock("node:child_process", () => ({
  execFile: Object.assign(() => {}, {
    [Symbol.for("nodejs.util.promisify.custom")]: mocks.execute
  }),
  spawn: mocks.spawn
}))
vi.mock("node:fs/promises", () => ({
  default: {
    readFile: mocks.readFile,
    writeFile: mocks.writeFile,
    mkdir: mocks.mkdir,
    access: mocks.access
  }
}))
vi.mock("node:timers/promises", () => ({ setTimeout: mocks.delay }))

import { resolveOllamaOptions } from "../ollama/config.js"
import {
  applyManager,
  detectManager,
  managerEnvironment,
  prepareManager
} from "../ollama/manager.js"
import {
  listeners,
  ollamaEnvironment,
  processIdentity,
  stopListener
} from "../ollama/process.js"

const identity = "1000 Mon Sep  1 12:34:56 2026 /usr/local/bin/ollama"
const appIdentity =
  "1000 Mon Sep  1 12:30:00 2026 /Applications/Ollama.app/Contents/MacOS/Ollama"
const appProcess = {
  pid: 333,
  identity: appIdentity,
  executable: "/Applications/Ollama.app/Contents/MacOS/Ollama",
  uid: 1000
}
const listener = {
  pid: 1234,
  identity,
  host: "127.0.0.1",
  executable: "/usr/local/bin/ollama",
  uid: 1000
}

beforeEach(() => {
  mocks.execute.mockReset().mockResolvedValue({ stdout: "" })
  mocks.readFile.mockReset()
  mocks.access.mockReset().mockRejectedValue(new Error("not installed"))
  mocks.writeFile.mockReset()
  mocks.mkdir.mockReset()
  mocks.spawn.mockReset()
  mocks.delay.mockReset().mockResolvedValue(undefined)
})
const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, "platform", { value: originalPlatform })
  vi.restoreAllMocks()
})

describe("process identity and shutdown", () => {
  it("reads a listener's actual bind, executable, owner, and birth time", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    mocks.execute
      .mockResolvedValueOnce({ stdout: "p1234\nn*:11434\n" })
      .mockResolvedValueOnce({ stdout: identity })
    expect(await listeners(11434)).toEqual([{ ...listener, host: "0.0.0.0" }])
    expect(mocks.execute).toHaveBeenCalledWith(
      "lsof",
      ["-nP", "-iTCP:11434", "-sTCP:LISTEN", "-Fpn"],
      expect.any(Object)
    )
  })
  it("distinguishes an empty port from a missing inspection tool", async () => {
    Object.defineProperty(process, "platform", { value: "linux" })
    mocks.execute.mockRejectedValueOnce({ code: 1, stdout: "", stderr: "" })
    expect(await listeners(11434)).toEqual([])
    mocks.execute.mockRejectedValueOnce({ code: "ENOENT" })
    await expect(listeners(11434)).rejects.toThrow("Install lsof")
  })
  it("refuses to signal a recycled PID", async () => {
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    mocks.execute.mockResolvedValue({
      stdout: identity.replace("12:34:56", "12:35:00")
    })
    await expect(stopListener(listener)).rejects.toThrow(
      "identity or owner changed"
    )
    expect(kill).not.toHaveBeenCalled()
  })
  it("refuses to signal another user's Ollama", async () => {
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    mocks.execute.mockResolvedValue({ stdout: identity })
    vi.spyOn(process, "getuid").mockReturnValue(2000)
    await expect(stopListener(listener)).rejects.toThrow(
      "identity or owner changed"
    )
    expect(kill).not.toHaveBeenCalled()
  })
  it("uses SIGTERM once, waits, and never escalates to SIGKILL", async () => {
    const kill = vi.spyOn(process, "kill").mockReturnValue(true)
    vi.spyOn(process, "getuid").mockReturnValue(1000)
    mocks.execute.mockResolvedValue({ stdout: identity })
    await expect(stopListener(listener)).rejects.toThrow("No force-kill")
    expect(kill).toHaveBeenCalledExactlyOnceWith(1234, "SIGTERM")
    expect(mocks.delay).toHaveBeenCalledTimes(40)
  })
  it("reads the start time in one locale and time zone", async () => {
    vi.stubEnv("LC_ALL", "en_GB.UTF-8")
    vi.stubEnv("TZ", "Asia/Kolkata")
    mocks.execute.mockResolvedValue({ stdout: identity })
    try {
      await processIdentity(1234)
    } finally {
      vi.unstubAllEnvs()
    }
    expect(mocks.execute).toHaveBeenCalledWith(
      "ps",
      ["-p", "1234", "-o", "uid=,lstart=,comm="],
      expect.objectContaining({
        env: expect.objectContaining({ LC_ALL: "C", TZ: "UTC" })
      })
    )
  })
  it("parses executable paths with spaces without dropping identity", async () => {
    mocks.execute.mockResolvedValue({
      stdout: identity.replace("/usr/local/bin", "/Applications/My Tools")
    })
    expect(await processIdentity(1234)).toMatchObject({
      executable: "/Applications/My Tools/ollama",
      uid: 1000
    })
  })
  it("preserves Linux Ollama settings without copying unrelated secrets", async () => {
    Object.defineProperty(process, "platform", { value: "linux" })
    mocks.readFile.mockResolvedValue(
      "OLLAMA_MODELS=/data/my models\0AWS_SECRET_ACCESS_KEY=private\0OLLAMA_ORIGINS=https://existing.example\0"
    )
    expect(await ollamaEnvironment(listener)).toEqual({
      OLLAMA_MODELS: "/data/my models",
      OLLAMA_ORIGINS: "https://existing.example"
    })
  })
  it("preserves macOS Ollama values containing spaces", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    mocks.execute.mockResolvedValue({
      stdout:
        "ollama serve PATH=/bin OLLAMA_MODELS=/data/my models OLLAMA_ORIGINS=https://example.com OTHER_SECRET=hidden"
    })
    expect(await ollamaEnvironment(listener)).toEqual({
      OLLAMA_MODELS: "/data/my models",
      OLLAMA_ORIGINS: "https://example.com"
    })
  })
})

describe("manager ownership", () => {
  it("does not inspect or overwrite global state for a stopped service", async () => {
    expect(await managerEnvironment({ kind: "system-service" })).toEqual({})
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it("refuses a launchd-supervised child instead of killing it", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    mocks.execute
      .mockResolvedValueOnce({ stdout: "1" })
      .mockResolvedValueOnce({
        stdout: "0 Mon Sep  1 12:00:00 2026 /sbin/launchd"
      })
      .mockResolvedValueOnce({
        stdout: "PID Status Label\n1234 0 homebrew.mxcl.ollama"
      })
    await expect(detectManager(listener)).rejects.toThrow(
      "supervised by launchd"
    )
  })
  it("refuses a Linux server owned by a different system service", async () => {
    Object.defineProperty(process, "platform", { value: "linux" })
    mocks.execute.mockResolvedValue({ stdout: "not-found" })
    mocks.readFile.mockResolvedValue("0::/system.slice/custom-ollama.service\n")
    await expect(detectManager(listener)).rejects.toThrow("another service")
  })

  it("recognizes the app owning the server instead of stopping its child", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    mocks.execute
      .mockResolvedValueOnce({ stdout: "333" })
      .mockResolvedValueOnce({ stdout: appIdentity })
    expect(await detectManager(listener)).toEqual({
      kind: "mac-app",
      appPath: "/Applications/Ollama.app",
      appProcess
    })
  })
  it("recognizes a stopped macOS app in a standard installation location", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    mocks.access.mockResolvedValueOnce(undefined)
    expect(await detectManager()).toEqual({
      kind: "mac-app",
      appPath: "/Applications/Ollama.app"
    })
    expect(mocks.access).toHaveBeenCalledWith("/Applications/Ollama.app")
  })
  it("does not mistake an unrelated installed systemd unit for the owner", async () => {
    Object.defineProperty(process, "platform", { value: "linux" })
    mocks.execute
      .mockResolvedValueOnce({ stdout: "loaded" })
      .mockResolvedValueOnce({ stdout: "9000" })
      .mockResolvedValueOnce({ stdout: "loaded" })
      .mockResolvedValueOnce({ stdout: "1234" })
    expect(await detectManager(listener)).toEqual({ kind: "user-service" })
  })
  it("refuses to change a managed service even when settings need updating", async () => {
    await expect(
      prepareManager(
        { kind: "system-service" },
        resolveOllamaOptions({ LAN: true }, {}, {})
      )
    ).rejects.toThrow("does not change launchctl, systemd, user, or machine")
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.spawn).not.toHaveBeenCalled()
  })
  it("keeps the apply boundary non-persistent as a defense in depth", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(0)
    await expect(
      applyManager(
        { kind: "user-service" },
        resolveOllamaOptions({ LAN: true }, {}, {}),
        {}
      )
    ).rejects.toThrow("process-scoped settings")
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(mocks.mkdir).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.spawn).not.toHaveBeenCalled()
  })
  it("passes settings only to the standalone child environment", async () => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() })
    mocks.spawn.mockReturnValue(child)
    const originalHost = process.env.OLLAMA_HOST
    const run = await applyManager(
      { kind: "cli" },
      resolveOllamaOptions({ FOREGROUND: true, LAN: true }, {}, {}),
      { OLLAMA_MODELS: "/models" }
    )
    expect(process.env.OLLAMA_HOST).toBe(originalHost)
    expect(mocks.spawn).toHaveBeenCalledWith(
      "ollama",
      ["serve"],
      expect.objectContaining({
        env: expect.objectContaining({
          OLLAMA_HOST: "0.0.0.0:11434",
          OLLAMA_MODELS: "/models",
          OLLAMA_ORIGINS: expect.stringContaining("moz-extension://*")
        })
      })
    )
    child.emit("exit", 0, null)
    await expect(run.session?.finished).resolves.toBe(0)
  })
  it("quits the macOS app and replaces it with a process-scoped child", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() })
    mocks.spawn.mockReturnValue(child)
    vi.spyOn(process, "getuid").mockReturnValue(1000)
    mocks.execute
      .mockResolvedValueOnce({ stdout: identity })
      .mockResolvedValueOnce({ stdout: appIdentity })
      .mockRejectedValueOnce(new Error("process exited"))
    const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === appProcess.pid && signal === "SIGTERM") return true
      throw Object.assign(new Error("missing"), { code: "ESRCH" })
    })
    const originalOrigins = process.env.OLLAMA_ORIGINS
    const run = await applyManager(
      { kind: "mac-app", appPath: "/Applications/Ollama.app", appProcess },
      resolveOllamaOptions({ FOREGROUND: true }, {}, {}),
      {},
      listener
    )
    expect(process.env.OLLAMA_ORIGINS).toBe(originalOrigins)
    expect(kill).toHaveBeenCalledWith(333, "SIGTERM")
    expect(mocks.execute).not.toHaveBeenCalledWith(
      "osascript",
      expect.any(Array),
      expect.any(Object)
    )
    expect(mocks.execute).not.toHaveBeenCalledWith(
      "launchctl",
      expect.arrayContaining(["setenv"]),
      expect.any(Object)
    )
    expect(mocks.spawn).toHaveBeenCalledWith(
      "ollama",
      ["serve"],
      expect.objectContaining({
        env: expect.objectContaining({
          OLLAMA_HOST: "127.0.0.1:11434",
          OLLAMA_ORIGINS: expect.stringContaining("chrome-extension://*")
        })
      })
    )
    child.emit("exit", 0, null)
    await expect(run.session?.finished).resolves.toBe(0)
  })
  it("treats an exit during the final poll as an exit, not a timeout", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(1000)
    vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      if (signal === "SIGTERM") return true
      throw Object.assign(new Error("missing"), { code: "ESRCH" })
    })
    let checks = 0
    mocks.execute.mockImplementation(async () => {
      checks += 1
      /** Identity survives every polled check and disappears only after the last delay. */
      if (checks > 41) throw new Error("process exited")
      return { stdout: identity }
    })
    await expect(stopListener(listener)).resolves.toBeUndefined()
    expect(mocks.delay).toHaveBeenCalledTimes(40)
  })
  it("waits past the CLI deadline while the macOS app finishes quitting", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() })
    mocks.spawn.mockReturnValue(child)
    vi.spyOn(process, "getuid").mockReturnValue(1000)
    let checks = 0
    mocks.execute.mockImplementation(async () => {
      checks += 1
      if (checks === 2) return { stdout: appIdentity }
      /** Slower than the 10s CLI deadline, well inside the app's own. */
      if (checks > 60) throw new Error("process exited")
      return { stdout: identity }
    })
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === appProcess.pid && signal === "SIGTERM") return true
      throw Object.assign(new Error("missing"), { code: "ESRCH" })
    })
    const run = await applyManager(
      { kind: "mac-app", appPath: "/Applications/Ollama.app", appProcess },
      resolveOllamaOptions({ FOREGROUND: true }, {}, {}),
      {},
      listener
    )
    expect(mocks.delay.mock.calls.length).toBeGreaterThan(40)
    expect(mocks.spawn).toHaveBeenCalledWith(
      "ollama",
      ["serve"],
      expect.any(Object)
    )
    child.emit("exit", 0, null)
    await expect(run.session?.finished).resolves.toBe(0)
  })
  it("uses a standalone process when no managed listener is running", async () => {
    Object.defineProperty(process, "platform", { value: "linux" })
    expect(await detectManager()).toEqual({ kind: "cli" })
    Object.defineProperty(process, "platform", { value: "darwin" })
    expect(await detectManager()).toEqual({ kind: "cli" })
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it("reads a stopped macOS app's host and port without changing launchctl", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    mocks.execute
      .mockResolvedValueOnce({ stdout: "0.0.0.0:12345" })
      .mockResolvedValueOnce({ stdout: "https://existing.example" })
    expect(
      await managerEnvironment({
        kind: "mac-app",
        appPath: "/Applications/Ollama.app"
      })
    ).toEqual({
      OLLAMA_HOST: "0.0.0.0:12345",
      OLLAMA_ORIGINS: "https://existing.example"
    })
    expect(mocks.execute).toHaveBeenCalledWith(
      "launchctl",
      ["getenv", "OLLAMA_HOST"],
      expect.any(Object)
    )
    expect(mocks.execute).not.toHaveBeenCalledWith(
      "launchctl",
      expect.arrayContaining(["setenv"]),
      expect.any(Object)
    )
  })
  it("reads app settings only from its running process", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" })
    mocks.execute.mockResolvedValue({
      stdout:
        "ollama serve OLLAMA_HOST=0.0.0.0:11434 OLLAMA_ORIGINS=https://existing.example"
    })
    expect(
      await managerEnvironment(
        { kind: "mac-app", appPath: "/Applications/Ollama.app" },
        listener
      )
    ).toEqual({
      OLLAMA_HOST: "0.0.0.0:11434",
      OLLAMA_ORIGINS: "https://existing.example"
    })
    expect(mocks.execute).toHaveBeenCalledWith(
      "ps",
      ["eww", "-p", "1234", "-o", "command="],
      expect.any(Object)
    )
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })
})
