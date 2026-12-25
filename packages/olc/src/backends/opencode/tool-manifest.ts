/**
 * Materializes and maintains the OpenCode bridge plugin.
 *
 * Purpose: OpenCode registers plugin tools when a plugin loads, so the set of
 * client tools it can call is whatever the manifest said at load time. This module
 * owns that manifest — writing it, diffing it against the running registration,
 * and reporting when OpenCode has to reload to pick up a change.
 *
 * Note: the plugin is installed outside the OpenCode project directory so the
 * proxy never writes into a user's workspace, and its sources are copied as
 * TypeScript — OpenCode's runtime executes them directly, so nothing compiles them. OpenCode resolves a `file://`
 * plugin's imports from the plugin's own directory, which is why the install step
 * links its plugin runtime next to the copied files. Without that link OpenCode
 * skips the plugin silently, so callers must verify registration.
 */
import fs from "node:fs"
import path from "node:path"
import type { BridgeToolDefinition, OpenAIToolDefinition } from "../../types.js"
import { isRecord } from "../../util.js"

const PLUGIN_FILES = ["bridge.ts", "json-schema.ts", "opencode-plugin.d.ts"]
const MANIFEST_FILENAME = "manifest.json"
const RUNTIME_LINK = "node_modules"

/** Tells a directory an earlier run left behind from one the user filled. */
const isOlcManifest = (file: string): boolean => {
  try {
    const manifest: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
    return (
      isRecord(manifest) &&
      manifest.version === 1 &&
      typeof manifest.endpoint === "string" &&
      typeof manifest.token === "string" &&
      Array.isArray(manifest.tools)
    )
  } catch {
    return false
  }
}

/**
 * Reduce an OpenAI `tools` array to the definitions the plugin can register.
 * Entries without a usable function name are dropped rather than guessed at, and
 * the result is name-sorted so a reordered request is not treated as a change.
 */
export const normalizeToolDefinitions = (
  tools: unknown
): BridgeToolDefinition[] => {
  if (!Array.isArray(tools)) return []
  const seen = new Set<string>()
  const definitions: BridgeToolDefinition[] = []

  for (const entry of tools as OpenAIToolDefinition[]) {
    const fn = isRecord(entry) ? entry.function : undefined
    const name =
      isRecord(fn) && typeof fn.name === "string" ? fn.name.trim() : ""
    if (!name || seen.has(name)) continue
    seen.add(name)
    definitions.push({
      name,
      description:
        isRecord(fn) && typeof fn.description === "string"
          ? fn.description
          : "",
      parameters: isRecord(fn) && isRecord(fn.parameters) ? fn.parameters : {}
    })
  }

  return definitions.sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * Registration identity of a manifest. Descriptions and parameter schemas are part
 * of it because the plugin reads them at load time, so a changed schema is as much
 * a reload trigger as a new tool name.
 */
export const manifestSignature = (
  definitions: BridgeToolDefinition[]
): string =>
  JSON.stringify(
    definitions.map((definition) => [
      definition.name,
      definition.description,
      definition.parameters
    ])
  )

export class ToolManifest {
  readonly directory: string
  private readonly ownsDirectory: boolean
  private readonly endpoint: string
  private readonly token: string
  private readonly log: (message: string) => void
  private definitions: BridgeToolDefinition[] = []
  private signature = manifestSignature([])
  private installed = false
  private wroteFiles = false
  private createdDirectory = false
  private warnedUninstalled = false

  constructor({
    directory,
    ownsDirectory = false,
    endpoint,
    token,
    log
  }: {
    directory: string
    /** True only for olc's own temp directory, which it may delete whole. */
    ownsDirectory?: boolean
    endpoint: string
    token: string
    log?: (message: string) => void
  }) {
    this.directory = directory
    this.ownsDirectory = ownsDirectory
    this.endpoint = endpoint
    this.token = token
    this.log = log ?? (() => {})
  }

  get manifestPath(): string {
    return path.join(this.directory, MANIFEST_FILENAME)
  }

  get pluginEntry(): string {
    return `file://${path.join(this.directory, "bridge.ts")}`
  }

  get names(): string[] {
    return this.definitions.map((definition) => definition.name)
  }

  /** A directory the user named can hold their own files under these names. */
  private assertNothingOverwritten(): void {
    if (this.ownsDirectory || isOlcManifest(this.manifestPath)) return
    const taken = [...PLUGIN_FILES, MANIFEST_FILENAME, RUNTIME_LINK].filter(
      (file) =>
        fs.lstatSync(path.join(this.directory, file), { throwIfNoEntry: false })
    )
    if (taken.length === 0) return
    throw new Error(
      `${this.directory} already has ${taken.join(", ")}, which olc did not write. Choose another --plugin-dir.`
    )
  }

  /**
   * Copy the plugin sources into the generated directory and link the runtime
   * OpenCode resolves plugin imports against. Returns whether the link exists,
   * since a missing one is the difference between a working bridge and a silently
   * ignored plugin.
   *
   * The manifest goes first because it is what marks the directory as olc's: an
   * install cut short after it can be repeated.
   */
  install({
    sourceDirectory,
    pluginRuntimeDirectory
  }: {
    sourceDirectory: string
    pluginRuntimeDirectory?: string | null
  }): { linked: boolean } {
    this.assertNothingOverwritten()
    this.createdDirectory = !fs.existsSync(this.directory)
    fs.mkdirSync(this.directory, { recursive: true })
    this.wroteFiles = true
    this.writeManifest()
    for (const file of PLUGIN_FILES) {
      fs.copyFileSync(
        path.join(sourceDirectory, file),
        path.join(this.directory, file)
      )
    }
    this.installed = true

    let linked = false
    if (pluginRuntimeDirectory && fs.existsSync(pluginRuntimeDirectory)) {
      const link = path.join(this.directory, RUNTIME_LINK)
      try {
        this.removeRuntimeLink()
        fs.symlinkSync(pluginRuntimeDirectory, link, "dir")
        linked = true
      } catch (error) {
        this.log(`Failed to link plugin runtime: ${(error as Error).message}`)
      }
    }

    return { linked }
  }

  /** olc only ever writes a link here, so a real `node_modules` is not its own. */
  private removeRuntimeLink(): void {
    const link = path.join(this.directory, RUNTIME_LINK)
    const entry = fs.lstatSync(link, { throwIfNoEntry: false })
    if (!entry) return
    if (!this.ownsDirectory && !entry.isSymbolicLink()) {
      throw new Error(`${link} is not a link olc made`)
    }
    fs.rmSync(link, { recursive: true, force: true })
  }

  /**
   * Take back what `install` wrote. Only olc's own temp directory is deleted
   * whole: `--plugin-dir` can name any directory, including one with files in it.
   */
  remove(): void {
    if (this.ownsDirectory) {
      fs.rmSync(this.directory, { recursive: true, force: true })
      return
    }
    if (!this.wroteFiles) return
    for (const file of [...PLUGIN_FILES, MANIFEST_FILENAME]) {
      fs.rmSync(path.join(this.directory, file), { force: true })
    }
    this.removeRuntimeLink()
    if (this.createdDirectory && fs.readdirSync(this.directory).length === 0) {
      fs.rmdirSync(this.directory)
    }
  }

  writeManifest(): void {
    fs.writeFileSync(
      this.manifestPath,
      `${JSON.stringify(
        {
          version: 1,
          endpoint: this.endpoint,
          token: this.token,
          tools: this.definitions
        },
        null,
        2
      )}\n`,
      "utf8"
    )
  }

  /**
   * Record the tools of one request. Returns `changed: true` when OpenCode has to
   * reload before it can call them, which is the caller's cue to dispose the
   * instance.
   *
   * `names` is what the caller may offer the model, and it is empty until the
   * plugin has been installed. A manifest that was never installed has no file
   * to write into, so its tools exist only in this object: reporting them as
   * registrable let a proxy publish tools nowhere and advertise them anyway,
   * which is how a model ends up calling a tool whose only possible result is
   * an error string. `installed` says which of the two answers this is.
   */
  sync(tools: unknown): {
    changed: boolean
    names: string[]
    installed: boolean
  } {
    const definitions = normalizeToolDefinitions(tools)
    const signature = manifestSignature(definitions)
    const changed = signature !== this.signature
    if (changed) {
      this.definitions = definitions
      this.signature = signature
    }

    if (!this.installed) {
      if (definitions.length > 0 && !this.warnedUninstalled) {
        this.warnedUninstalled = true
        this.log(
          `The bridge plugin is not installed at ${this.directory}, so ${definitions.length} client tool(s) cannot be published and will not be offered to the model.`
        )
      }
      return { changed, names: [], installed: false }
    }

    if (changed) this.writeManifest()
    return { changed, names: this.names, installed: true }
  }

  /** Names the manifest declares that OpenCode does not report as registered. */
  missingRegistrations(registeredIds: unknown): string[] {
    const registered = new Set(
      Array.isArray(registeredIds) ? (registeredIds as string[]) : []
    )
    return this.names.filter((name) => !registered.has(name))
  }
}
