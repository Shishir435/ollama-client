# olc

One CLI for native Ollama, local agent proxies, and olc-managed Docker servers.
With no arguments, `olc` starts or reuses **native Ollama** with browser-extension
access. Ollama keeps its own API and default port; it does not run behind the
agent proxy.

| Command | Behavior | Default bind |
| --- | --- | --- |
| `olc` | Start or reuse native Ollama | `127.0.0.1:11434` |
| `olc --lan` | Start/reuse a compatible LAN server | `0.0.0.0:11434` |
| `olc -b codex` | Start the Codex proxy | `127.0.0.1:8083` |
| `olc -b opencode` | Start the OpenCode proxy | `127.0.0.1:8084` |
| `olc -b fm` (or `-b apple`) | Serve Apple Foundation Models (macOS 27) | `127.0.0.1:8085` |
| `olc -b laya` | Build/start the Laya decision API in Docker | `127.0.0.1:8086` |
| `olc -b searxng` | Start SearXNG and Valkey in Docker | `127.0.0.1:8080` |
| `olc list` | List running backends and Docker services started by olc | — |

`-b` and `--backend` are aliases. `--backend=codex` also works.

**Migration:** bare `olc` previously selected OpenCode. Update scripts to
`olc -b opencode --foreground` to keep that behavior. An explicit `OLC_BACKEND` or config
`BACKEND` still takes precedence over the new default. These defaults ship with
the next release; older installed bundles keep their previous behavior.

In either explicit agent mode, olc is an OpenAI-compatible HTTP front end for a local agent runtime, with a **tool
bridge** so an OpenAI-compatible client can run its own tools inside the
runtime's turn. Bundled backends serve [OpenCode](https://opencode.ai) and the
official [Codex CLI](https://developers.openai.com/codex/cli).

Any client that already speaks `/v1/chat/completions` — Ollama Client's
OpenAI-compatible provider, an SDK, `curl` — can use those models, tool calling
included, without knowing what is behind the proxy.

```
client  ──  POST /v1/chat/completions (messages + tools)  ──▶  olc  ──▶  backend turn
        ◀──  tool_calls delta, finish_reason=tool_calls    ──         (turn parked)
        ──  POST /v1/chat/completions (… + tool results)   ──▶  olc  ──▶  same turn resumed
        ◀──  content deltas, finish_reason=stop            ──
```

## Short aliases

| Scope | Aliases |
| --- | --- |
| Shared | `-b` backend, `-H` host, `-p` port, `-o` origins, `-c` config, `-D` detached, `-f` foreground, `-d` debug, `-h` help |
| Ollama | `-l` LAN, `-L` local, `-O` binary, `-k` check, `-j` JSON |
| Proxy | `-K` API key, `-s` system prompt, `-n` no bridge |
| OpenCode | `-u` URL, `-x` binary, `-a` agent, `-P` project, `-t` allowed tools, `-g` plugin directory |
| Codex | `-C` binary, `-W` workspace, `-w` web-search mode |
| Apple Foundation Models | `-F` binary |

Short flags take separate values (`-p 8083`); long flags also accept
`--name=value`. Short flags are case-sensitive and are not combined into clusters.

## Background and foreground mode

All three backends default to **detached** mode. `--debug` keeps the command
in the **foreground** with diagnostic output; `--foreground` does the same
without enabling verbose logging. `--detached` explicitly selects the default.
Contradictory `--foreground --detached` or `--debug --detached` combinations fail.

```bash
olc                          # native Ollama, background
olc --lan                    # configure LAN, background
olc --debug                  # attached native diagnostics
olc -b codex                 # detached Codex proxy
olc -b opencode --detached    # detached OpenCode proxy
olc -b codex --foreground     # attached proxy, normal logs
olc -b opencode --debug       # attached proxy, verbose logs
```

- A detached proxy prints its URL, PID, log path, and stop instruction after
  both its HTTP listener and backend are ready. Logs are private per-run files
  under `~/.olc/logs/`; `OLC_LOG_DIR` overrides that directory. Startup failure
  returns a nonzero exit code, states the child's own reason, and names the log.
- An occupied port is an error; olc never stops an existing proxy to replace it.
  The port is checked before anything is launched, and the failure names the
  occupant — its PID, and whether it answered `/` as an olc proxy and for which
  backend — plus a nearby port that is actually free:

  ```
  olc: Port 8084 is already in use. It is an olc opencode proxy (PID 73241) —
       the extension can use it at http://127.0.0.1:8084 as it is.
       Stop it with `kill -TERM 73241`, or run this one on a free port:
       olc -b opencode --port 8085.
  ```

  A process that does not answer as an olc proxy is reported and left alone.
- Proxy configuration is handed to the child over private IPC, not written to
  disk or duplicated in child arguments. Parent loss before accepting startup
  shuts down the new child. After handoff, closing the terminal leaves it running.
- Foreground proxies stop on Ctrl-C. A standalone Ollama started in foreground
  streams its server logs to stderr, enables `OLLAMA_DEBUG` with `--debug`, and
  stops with its CLI session. Its exit code is propagated.
- Already-running Ollama and app/service-managed Ollama remain with their owner.
  Foreground mode stays attached as a readiness monitor, with diagnostics on
  stderr; Ctrl-C exits only the monitor. Server logs remain with the app/service.
  `--check` always returns immediately after its read-only check, even with debug.
- `OLC_DETACHED=false` or JSON config `"DETACHED": false` selects foreground by
  default. CLI flags override that setting; debug logging always requires
  foreground mode, including debug enabled through config/environment.

Detached proxies are background processes, not installed login/reboot services.
For a process supervisor or container, use `--foreground`. On Unix, stop the
reported detached proxy with `kill -TERM <pid>` so its backend can clean up.
On Windows, prefer foreground for terminal-controlled shutdown; stopping a
background process through Task Manager does not guarantee graceful cleanup.

## Why a bridge

An agent runtime like OpenCode runs its own loop with its own tools; it does not
forward a caller's tool definitions to the model. The bridge closes that gap:

1. The tools of a request are handed to the backend, which makes its runtime able
   to call them — for OpenCode, by generating a plugin and reloading it.
2. When the model calls one, the backend hands it to the core, which **parks** the
   call and interrupts the stream with an OpenAI `tool_calls` delta plus a
   `tool_calls` finish reason. The runtime's turn stays alive, blocked on the
   parked call.
3. The client executes the tool and sends its next request. The trailing `tool`
   messages carry the same ids, so that request **resumes the same turn** rather
   than starting a new one.

A browser extension cannot host a server, so the client's next request is the
only channel a tool result can come back through. Correlating on the tool-call id
is what keeps the client a plain OpenAI caller: no proxy-specific endpoints, no
side channel, no client-side special cases.

## Install and run

Requires Node ≥ 22.12 and an existing [Ollama installation](https://ollama.com/download) for native mode. macOS/Linux also need `lsof` for safe listener inspection. The OpenCode backend needs the `opencode` binary on
`PATH` (or `--opencode`). The Codex backend needs the `codex` binary on `PATH`
(or `--codex`) and an existing `codex login`; olc never reads, stores, or proxies
the user's OpenAI credentials. If that sign-in is missing or expires, the turn
fails with `"code": "upstream_auth_required"` and status `502` — not `401`,
which would tell the client its own key was refused. A non-streaming request
gets that as an HTTP `502` with the code in its `error` body; a streaming one
has already received `200`, so it arrives as an SSE `error` event carrying
`status: 502` and the same code. Run `codex login` again on the machine
running olc.

Docker backends are optional and require Docker Engine or Docker Desktop; the
SearXNG backend also requires the Docker Compose v2 plugin. `olc -b laya`
builds olc's CPU HTTP server image around the official Laya inference package
from the bundled Dockerfile on first use. Laya downloads
its model into a Docker volume on first inference. `olc -b searxng` writes a
private local config under olc's data directory (normally `~/.olc/services/searxng`), then starts SearXNG and
Valkey without a repository clone or manual Compose setup. Both services bind
to loopback by default; use `--port <port>` on the start command if a default
port is already occupied, for example `olc -b searxng --port 18080`.
Managed starts resolve the port from `--port`, `OLC_PORT`, `PORT` in the selected
`--config` file, then the service default.

Fresh SearXNG installs use the pinned image `2026.9.25-12f8b6515`. olc refreshes
its managed Compose file on each start and updates only image defaults marked
as olc-managed. Existing `.env` files without that marker keep their current
`SEARXNG_VERSION`, including `latest`; edit that value explicitly to migrate a
legacy install or choose another image.

```bash
olc -b laya
olc -b laya status
olc -b searxng
olc -b searxng status
olc list
olc -b laya stop
olc -b laya rm                 # remove container, keep model cache
olc -b laya rm --purge-data    # also delete model cache
olc -b searxng stop            # pause containers; preserve config and volumes
olc -b searxng rm              # remove containers; keep config and volumes
olc -b searxng rm --purge-data # delete SearXNG data and managed config
```

Laya serves typed decisions at `http://127.0.0.1:8086/v1/systemone`; SearXNG
serves JSON search at `http://127.0.0.1:8080`. `olc list --json` returns running
native Ollama, CLI proxy, and Docker services started by olc as JSON. Process
entries include their PID; Docker entries include a health check. `stop`
preserves service containers, config, and data. `rm` removes containers but preserves data unless
`--purge-data` is supplied. The first Laya build and model download need network
access; its first inference downloads the model. A healthy SearXNG endpoint does
not guarantee every upstream search engine will return results; engines can
rate-limit or challenge requests. `olc --version` reports the CLI release; Laya's
`/health` response includes the bundled inference package version.
SearXNG lifecycle commands verify olc's ownership marker before using Compose;
purge removes only olc's local files and preserves unrelated files in that directory.
If the SearXNG Compose file has been customized, purge removes the bundled
SearXNG containers and data volumes but leaves the customized Compose file,
`.env`, and `core-config/settings.yml` in place so added services are not
orphaned. Added services and volumes are left untouched; they may still be
running. The CLI prints the retained directory. Manage or stop added services
with that Compose file, then inspect the retained directory before cleanup.
Remove only the listed OLC config files if they are no longer needed; preserve
other files and directories because they may contain user data.

Nothing is published to a registry. Release bundles can be installed directly.

Each release publishes `olc.sh`, `olc.ps1`, and a `sha256` for each, so the
recommended path pins a wrapper to a tag and verifies it before it runs — see
[installing without piping to a shell](https://www.ollamaclient.in/developers/#install-without-piping-to-a-shell),
which also covers installing the archive with no wrapper at all.

The site serves the same wrappers at a mutable URL for a quicker, unverified
install:

```powershell
# Windows PowerShell
irm https://ollamaclient.in/olc.ps1 | iex
```

```bash
# macOS / Linux
curl -fsSL https://ollamaclient.in/olc.sh | sh
```

Both installers download a checksum-verified archive from the project's GitHub
release. Set `OLC_VERSION` to install a specific tag, or `OLC_INSTALL_DIR` to
change the destination. Node remains an explicit prerequisite; olc itself and
its runtime dependency are bundled, so npm is not involved.

To run from a clone instead:

```bash
pnpm install
pnpm proxy:bundle          # one minified file: packages/olc/dist/olc.mjs
packages/olc/bin/olc       # start/reuse native Ollama
packages/olc/bin/olc -b opencode --port 9000 --debug
```

`bin/olc` is a POSIX shell launcher. It runs the bundle when one exists, falls
back to the compiled output, and finally to the TypeScript sources through `tsx`,
so it works in a fresh checkout either way. On Windows, run
`node packages/olc/dist/olc.mjs` directly.

Other entry points, from the repository root:

```bash
pnpm olc                   # native Ollama from source
pnpm proxy:opencode        # run OpenCode from source
pnpm proxy:opencode:debug  # run OpenCode with verbose logging
pnpm proxy:codex           # run Codex from source
pnpm proxy:codex:debug     # run Codex with verbose logging
pnpm proxy                 # compatibility alias for OpenCode
pnpm proxy:debug           # compatibility alias for verbose OpenCode
pnpm proxy:build           # per-file build with type declarations, for embedding
```

The bundle inlines the runtime dependency. The portable install uses
`dist/olc.mjs` and the bridge plugin without installing npm dependencies.

To create an npm tarball, run `pnpm proxy:pack`.
The command builds the compiled output and generates a publish manifest with
the release version from the root `package.json`. Publish the resulting
tarball when releasing to npm.

If nothing is listening on the configured OpenCode URL, olc starts one itself in
a temporary workspace and stops it on exit.

To serve Codex instead:

```bash
codex login
olc --backend codex
```

The adapter starts `codex app-server` over stdio, creates ephemeral read-only
threads, and maps its streamed messages, reasoning, model catalog, and dynamic
tool calls onto the same OpenAI-compatible API. Codex account entitlements and
usage limits still apply.

### Updating

```bash
olc --version              # what is installed
olc update                 # install the latest release
olc update 0.13.3          # install a specific release
olc update --check         # report what is available; install nothing
olc update --json          # one JSON result on stdout, errors included
```

`olc update` downloads the same checksum-verified archive the installers use,
from the release the GitHub API named — never a URL assembled from the argument.
It replaces the directory it is running from, keeping the previous version until
the new one is in place, so a failed download or a refused rename leaves the
working installation exactly as it was.

What it refuses, and why:

- **A version with no release**, by name, listing the versions that do exist:
  `Version 9.9.9 does not exist. Recent releases: 0.13.3, 0.13.2, ...`
- **An argument that is not a version number**, before it reaches a URL.
- **A repository checkout** - there is nothing to replace, and overwriting the
  directory would take a working tree with it. Use `git pull`.
- **Walking a development build backwards.** If the installed version is ahead of
  every release, `olc update` says so instead of downgrading; naming that release
  explicitly still installs it, because then it was asked for.

`olc update --check` never touches the installation. Windows may refuse to
replace a directory olc is running from; the failure says so and the previous
version stays in place.

One update runs per installation at a time, held by an exclusive lock file
beside it (`.olc-update-<name>.lock`); a lock whose owner has exited, or that is
older than ten minutes, is taken over rather than left to block. The directory
swap holds off `SIGINT` and `SIGTERM` for the moment the installation is being
renamed. A kill that cannot be caught leaves the previous version at
`.olc-previous-<name>` beside the installation, and the next `olc update`
restores it; if `olc` itself is gone, move that directory back by hand.

### Versioning

The extension and olc share the version in the repository root's
`package.json`. For a release, update that field and add the matching release
heading to `CHANGELOG.md`.

`pnpm proxy:bundle` embeds the root version in the portable CLI.
`pnpm proxy:pack` embeds the same version in the npm CLI and writes it to the
generated publish manifest. Both packages report it through `olc --version`.

### Use it from Ollama Client

For native mode, select the built-in **Ollama** provider at
`http://127.0.0.1:11434`. For Codex/OpenCode, add a **custom OpenAI-compatible provider** with base URL
`http://127.0.0.1:8083/v1` for Codex or `http://127.0.0.1:8084/v1` for OpenCode, then pick a model from the list. Tool calling, vision
and reasoning are advertised per model from the backend's own metadata, so the
client enables them the same way it does for any other provider — no overrides.

Reasoning effort follows OpenCode's model variants. `GET /v1/models` reports
only the canonical levels that the selected OpenCode model actually exposes.
The proxy merges OpenCode's v2 model list with its legacy provider metadata,
because some OpenCode releases omit variants from `/api/model` while still
reporting them through `/config/providers`.
`POST /v1/chat/completions` accepts either `reasoning_effort` or
`reasoning.effort`; an explicit level is forwarded as OpenCode's `variant`.
Omitting it (or sending `auto`) leaves the variant unset so OpenCode chooses its
default. A level the model does not report is rejected with `400` rather than
silently changed to a nearby level.

## MCP bridge

`olc mcp -c <file>` bridges stdio MCP servers to the browser extension, which
cannot spawn processes. It is a foreground process that serves each configured
server over Streamable HTTP on `127.0.0.1:8086`; Ctrl-C or SIGTERM stops every
child. Children start on the first request, never through a shell.

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/docs"]
    },
    "memory": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-memory"],
      "env": { "MEMORY_FILE_PATH": "/Users/me/memory.json" }
    }
  }
}
```

This is the `mcpServers` format Claude Desktop and Cursor use, so a server's
README snippet pastes in unchanged. The VS Code `servers` key is accepted too;
use one of the two, not both. Optional top-level `port` (8086), `host`
(`127.0.0.1`) and `token` (else `OLC_MCP_TOKEN`, else generated at start).
Entry fields are `command`, `args`, `env` and `cwd` (a relative `cwd` resolves
against the config file's directory); `disabled: true` skips an entry and
unknown keys are ignored. Remote entries (`url`, or `type` of `http`, `sse` or
`streamable-http`) are not bridged: olc prints
`skipped <name>: remote server — add its URL in the extension directly` on
stderr, and at least one stdio server must remain. Server names match
`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`.

On start olc prints `<name>  http://127.0.0.1:8086/mcp/<name>` for each server
and the token once. In the extension open Settings → Connectors → Connect
bridge, enter the URL `http://127.0.0.1:8086`, then paste the token; the
extension lists the servers from `GET /servers` and connects each one.

- `GET /servers` takes the same token and `Origin` rules as `/mcp/<name>` and
  answers `{"bridge":"olc-mcp","version":"<olc version>","servers":[{"name":"<name>","path":"/mcp/<name>"}]}`
  in config order, stdio servers only, without starting any child. Other methods
  are `405`.
- `POST /mcp/<name>` needs `Authorization: Bearer <token>` (`401` otherwise). A
  request with an `Origin` must come from `chrome-extension://` or
  `moz-extension://` (`403` otherwise). The body is one JSON-RPC message; batches
  and bad JSON are `400`, bodies over 4 MB `413`, and an unanswered request
  `504` after 120 seconds.
- Each child keeps one real stdio session. The first `initialize` goes to the
  child; later ones are answered from its cached result, and every `initialize`
  mints its own virtual `Mcp-Session-Id`. Any other request must carry a live
  one: missing is `400`, unknown or ended is `404`, so the client re-initializes.
  `notifications/cancelled` reaches the child only for that session's own
  in-flight request id. `DELETE` ends just that session. Duplicate
  `notifications/initialized` are swallowed. When a child exits, all its sessions
  end at once and in-flight requests fail with `502` once stdout drains; a new
  `initialize` during that short window gets `502`, and afterwards respawns it.
- Requests the child makes of the client (sampling, elicitation) are refused
  with `-32601`. `GET /mcp/<name>` is `405`, and
  `GET /health` answers `{"ok":true}` without a token. Child stderr is relayed
  prefixed with `[<name>]`; `--debug` also logs non-JSON stdout. On SIGINT or
  SIGTERM the bridge stops its children; if any survive the deadline it names
  them and exits `1`.

## Options

Command line wins, then the environment, then `config.json`, then the default.

### Native Ollama

- `--lan` switches to `0.0.0.0`; `--local` restores `127.0.0.1`. Existing LAN
  access is preserved by plain `olc`. Explicit `--host` and `--port` override defaults.
- Native configuration uses `OLLAMA_HOST` (`host:port`) and `OLLAMA_ORIGINS` from
  the environment or JSON config. Generic file `PORT`/`BIND_HOST` and proxy
  `OLC_PORT`/`OLC_BIND_HOST` are ignored in native mode, so old proxy settings
  cannot move Ollama to port 8083. `--ollama` / `OLC_OLLAMA_PATH` selects a binary.
- Extension origins are merged with configured origins, including
  `--allowed-origins`, `OLC_ALLOWED_ORIGINS`, and the running server's origins
  when restarting. Other Ollama environment settings are preserved.
- `olc --check` is read-only. `olc --check --json` emits one JSON result on
  stdout; diagnostics go to stderr. Combine `--check --lan` to require LAN bind.
  Exit codes are `0` ready/help, `1` not ready/runtime error, `2` usage/config error.
- **No native authentication:** `--api-key` and proxy API-key configuration are
  rejected in native mode. LAN access is for trusted networks only; a firewall
  is still needed. Restarts interrupt active generations.

olc never calls `launchctl setenv`, writes a systemd drop-in, changes Windows
user/machine variables, edits a shell profile, or writes Ollama configuration.
`OLLAMA_*` values are supplied only to the standalone `ollama serve` process
that olc starts. A detached server retains them only for that process's lifetime;
a foreground server loses them when it stops.

An already-compatible macOS app, systemd service, Windows tray process, or other
managed server is reused unchanged. When the macOS app needs a different bind or
origin, olc gracefully quits the app, waits for its verified listener to exit,
and starts a standalone child with process-scoped settings. It does not relaunch
or reconfigure the app. The app gets a minute to finish quitting, far longer than
the ten seconds a CLI `SIGTERM` is given: while the wait lasts Ollama is still
serving, whereas giving up early would abandon an app that was already asked to
quit and never start its replacement. If the listener is still up when that
deadline passes, no replacement is started and the running server is left as it
is. Other incompatible managed services remain untouched and
must be stopped for a standalone session or configured through their owner.
Standalone Unix processes are identity-checked before `SIGTERM`; olc never
escalates to a force-kill. Detached logs go to `~/.ollama/olc.log`.
`--check` remains read-only.

Ollama Client does not require this CLI. Users can set `OLLAMA_ORIGINS` and
`OLLAMA_HOST` manually by following the
[provider setup guide](https://www.ollamaclient.in/guides/provider-setup/).
From a repository clone, `tools/setup/ollama-env.sh` remains an optional Bash
helper for that setup. Installing olc provides stricter ownership checks and
readiness reporting. Ollama itself is installed separately.

### Proxy core (`-b codex` / `-b opencode`)

| Option | Flag | Environment | Default |
| --- | --- | --- | --- |
| `PORT` | `--port`, `-p` | `OLC_PORT` | Codex: `8083`; OpenCode: `8084` |
| `BIND_HOST` | `--host` | `OLC_BIND_HOST` | `127.0.0.1` |
| `API_KEY` | `--api-key` | `OLC_API_KEY` | none (no auth) |
| `ALLOWED_ORIGINS` | `--allowed-origins` | `OLC_ALLOWED_ORIGINS` | the extension schemes |
| `BACKEND` | `--backend`, `-b` | `OLC_BACKEND` | CLI: `ollama`; embedded proxy: `opencode` |
| `SYSTEM_PROMPT` | `--system-prompt` | `OLC_SYSTEM_PROMPT` | the client's |
| `BRIDGE_ENABLED` | `--no-bridge` to disable | `OLC_BRIDGE_ENABLED` | `true` |
| `DEBUG` | `--debug` | `OLC_DEBUG` | `false` |
| `REQUEST_TIMEOUT_MS` | — | `OLC_REQUEST_TIMEOUT_MS` | `300000` |
| `MAX_PARKED_TURNS` | — | `OLC_MAX_PARKED_TURNS` | `4` |
| `QUEUE_CANCEL_GRACE_MS` | — | `OLC_QUEUE_CANCEL_GRACE_MS` | `10000` |
| `QUEUE_FORCE_RELEASE_MS` | — | `OLC_QUEUE_FORCE_RELEASE_MS` | `60000` |
| `QUEUE_MAX_DEPTH` | — | `OLC_QUEUE_MAX_DEPTH` | `8` |
| `QUEUE_MAX_WAIT_MS` | — | `OLC_QUEUE_MAX_WAIT_MS` | `120000` |

`REQUEST_TIMEOUT_MS`, `BRIDGE_CALL_TIMEOUT_MS`, `BRIDGE_BATCH_MS`,
`SUSPENDED_TURN_TTL_MS`, `MAX_PARKED_TURNS`, `QUEUE_CANCEL_GRACE_MS`,
`QUEUE_FORCE_RELEASE_MS`, `QUEUE_MAX_DEPTH` and `QUEUE_MAX_WAIT_MS` follow the same precedence with `OLC_`-prefixed
environment variables.

#### Parked turns

A request whose tools the runtime calls is answered with a `tool_calls` delta
and left parked: the backend session stays alive waiting for the result, and
whichever later request carries it resumes that same turn.

A client is not obliged to come back. The browser agent, for one, sends a full
conversation per step and treats the tool call it gets as the step's answer —
each decision is an isolated session it never resumes. Nothing in the wire
says so in advance, and it must not be guessed at: a client may legitimately
start fresh work while still computing a result for a turn it left parked.

So the number of parked turns is bounded instead. `MAX_PARKED_TURNS` (default
`4`) is how many may sit parked at once; admitting a fresh turn discards the
oldest above that, never one whose resume request already exists. Turns whose
request forced a tool call (`tool_choice` `"required"` or a named function)
go first: they are decisions a client usually does not resume, while a turn
that left the call to the model is usually one whose client is still running
the tool — a chat turn waiting on a browser task, say, while that task's own
decisions park beside it. Each turn still carries its own
`SUSPENDED_TURN_TTL_MS` deadline, and each parked call its
`BRIDGE_CALL_TIMEOUT_MS` one; both default to fifty minutes, because a client
tool can take as long as its user does. Raise the cap for a
client that genuinely interleaves several tool-calling turns; it is clamped to
at least one, because parking is how a tool call reaches the client and zero
would disable client tool calling rather than bound it.

#### Who may call it

The proxy listens on loopback and runs an agent, so a page in the user's browser
must not be able to drive it. A request carrying a browser `Origin` is refused
with `403` unless that origin is allowed; a request with no `Origin` — a CLI, a
script, an extension's own background fetch — is not affected.

The default allows `chrome-extension://*`, `moz-extension://*` and
`safari-web-extension://*`, which is what the extension this proxy serves sends.
Add a web client explicitly:

```bash
olc --allowed-origins http://localhost:3000
```

`--allowed-origins "*"` restores the old wildcard. Do not combine it with a
missing `API_KEY` unless nothing untrusted can reach the port.

### OpenCode backend

| Option | Flag | Environment | Default |
| --- | --- | --- | --- |
| `OPENCODE_SERVER_URL` | `--opencode-url` | `OPENCODE_SERVER_URL` | `http://127.0.0.1:4097` |
| `OPENCODE_PATH` | `--opencode` | `OPENCODE_PATH` | `opencode` |
| `OPENCODE_AGENT` | `--agent` | `OPENCODE_PROXY_AGENT` | OpenCode's default |
| `PROJECT_DIR` | `--project-dir` | `OPENCODE_PROXY_PROJECT_DIR` | temporary workspace |
| `ALLOW_OPENCODE_TOOLS` | `--allow-opencode-tools` | `OPENCODE_PROXY_ALLOW_OPENCODE_TOOLS` | none |
| `PLUGIN_DIR` | `--plugin-dir` | `OPENCODE_PROXY_PLUGIN_DIR` | under the system temp dir |
| `AUTO_APPROVE_PERMISSIONS` | — | `OPENCODE_PROXY_AUTO_APPROVE_PERMISSIONS` | `true` |
| `USE_ISOLATED_HOME` | — | `OPENCODE_USE_ISOLATED_HOME` | `false` |
| `EVENT_FIRST_DELTA_TIMEOUT_MS`, `EVENT_IDLE_TIMEOUT_MS`, `POLL_TIMEOUT_RETRIES` | — | `OPENCODE_PROXY_*` | `6000`, `12000`, `2` |

#### The runtime's own tools are off by default

Every tool id OpenCode reports is explicitly disabled per turn unless listed in
`ALLOW_OPENCODE_TOOLS`. The client that talks to this proxy has its own tool
inventory and its own approval flow; an agent quietly reaching for `bash` or
`write` instead is neither visible nor wanted there. Opt individual tools back in
by id with `--allow-opencode-tools`.

`web_search` is also the client's per-turn search intent. Its execution policy
can request client-managed, automatic, or native-only search. Automatic uses
OpenCode's `websearch` when discovered and otherwise preserves the client tool as
a SearXNG/Brave/Tavily fallback. Native-only removes that fallback and therefore
fails closed when `websearch` is absent. Native `webfetch` remains off unless the
operator explicitly lists it; a web-search request alone does not grant arbitrary
URL fetching. Clients without a policy annotation retain automatic behavior.

### Codex backend

| Option | Flag | Environment | Default |
| --- | --- | --- | --- |
| `CODEX_PATH` | `--codex` | `OLC_CODEX_PATH` (or `CODEX_PATH`) | `codex` |
| `CODEX_PROJECT_DIR` | `--codex-project-dir` | `OLC_CODEX_PROJECT_DIR` | isolated temporary workspace |
| `CODEX_WEB_SEARCH_MODE` | `--codex-web-search` | `OLC_CODEX_WEB_SEARCH_MODE` | `cached` |

Codex runs with `approvalPolicy: never`, a read-only sandbox, and an ephemeral
thread rooted in the dedicated workspace. The client-provided tools are exposed
through App Server dynamic tools; every tool result still returns through the
existing OLC/OpenAI tool-call round trip, so Ollama Client remains the approval
and execution boundary. `--no-bridge` disables those dynamic tools. When App
Server reports native image generation, olc publishes a dedicated
`codex/image-generation` model and exposes its result through the
OpenAI-compatible Images endpoint. Ordinary Codex models remain text-output models;
older Codex builds simply omit the image-generation model.

For ordinary chat turns, an incoming `web_search` function is explicit per-turn
intent. olc removes the duplicate dynamic tool and starts that Codex thread with
search set to the client-requested `cached`, `indexed`, or `live` mode, capped by
`CODEX_WEB_SEARCH_MODE`. A turn without the function—or one explicitly requesting
client-managed execution—always starts with search `disabled`. Automatic mode
preserves the client function as fallback when native search is operator-disabled;
native-only removes it and fails closed. Image turns always disable search.
Codex `webSearch` lifecycle items are forwarded as reasoning-status deltas, while
commentary-phase messages stay in reasoning instead of being concatenated into
the final answer. Debug mode reports the selected native mode and the number of
observed search events, but never logs the query text.

### Apple Foundation Models backend

| Option | Flag | Environment | Default |
| --- | --- | --- | --- |
| `FM_PATH` | `--fm` | `OLC_FM_PATH` | `fm` |

macOS 27 ships Apple's on-device model with an `fm` CLI whose `fm serve`
already speaks Chat Completions. It cannot be added to a browser extension
directly: it answers the CORS preflight and then refuses the request itself
with `403 Cross-site requests are not allowed` because the extension sends an
`Origin`. `olc -b fm` starts `fm serve` on a private Unix socket, relays turns
to it, and applies the proxy's own origin policy instead.

It exists only on macOS: on Linux and Windows `-b fm` and `-b apple` are refused
with that reason, and `olc --help` does not list them.

It publishes one model, `apple/foundation`, with an 8,192-token context, text
and image input, and no tool calling: offered a tool, the model answers in
prose, so the catalog says so and a client sends none. It suits short chats,
rewording and summarising a selection; retrieval and web search fill the
window quickly. A conversation that outgrows it, and a request Apple's
guardrails decline, are both reported in those words. Startup fails with a
named reason when `fm` is missing or `fm available` says the model is not
ready (Apple Intelligence off, or still downloading).

## Endpoints

| Route | Purpose |
| --- | --- |
| `GET /health`, `GET /` | liveness, which backend is serving, and what the proxy is holding |
| `GET /v1/models`, `GET /v1/models/:id` | the backend's catalog with capability metadata |
| `POST /v1/chat/completions` | streaming and non-streaming completions, tool calls included |
| `POST /v1/images/generations` | one native generated image as `b64_json` when the backend advertises image output |
| `POST /bridge/call` | registered by the OpenCode backend; loopback-only, requires the per-run bridge token |

`GET /health` answers `200` with `status: "ok"` whenever the process is up, so a
probe that only reads `status` keeps working. What it is actually doing is
alongside: `degraded` (a stalled or force-released queue, or a bridge whose
plugin could not be confirmed), `queue` (running label, depth, stalled flag and
age, orphaned tasks, last failure), `turns` (parked turns, pending tool calls,
resume holds), `bridge` (enabled, plugin linked, plugin confirmed) and
`managedRuntime`. The route is authentication-exempt, so it carries counts,
flags, request ids and durations only — never session ids, prompt text or
tokens.

## Layout

The core is runtime-agnostic; everything OpenCode-specific lives in its backend.

| Path | Owns |
| --- | --- |
| `src/cli.ts` | flags, config file, signals |
| `src/proxy.ts` | composition: config, registry, server, routes |
| `src/config.ts` | core option precedence, plus the helpers backends resolve their own with |
| `src/core/http.ts` | the small `node:http` router, JSON bodies, SSE headers |
| `src/core/chat-route.ts` | the chat turn lifecycle: streaming, hand-off, resume |
| `src/core/pending-tool-calls.ts` | parked calls, correlation ids, deadlines |
| `src/core/client-tools.ts` | the `callClientTool` port handed to a backend |
| `src/core/openai-wire.ts` | OpenAI ⇄ prompt translation and chunk shapes |
| `src/core/models-route.ts` | `/v1/models` over whatever the backend reports |
| `src/core/image-route.ts` | validated OpenAI-compatible image generations |
| `src/backends/types.ts` | the backend port and its contract |
| `src/backends/registry.ts` | name → backend factory |
| `src/backends/opencode/` | the OpenCode adapter: server supervision, catalog, plugin manifest, turn reading |
| `src/backends/opencode/plugin/` | the plugin OpenCode loads; TypeScript, copied at run time and executed by OpenCode's runtime |
| `src/backends/codex/` | the Codex App Server process, JSONL protocol, model and dynamic-tool mappings |

## Adding a backend

Implement `AgentBackend` from `src/backends/types.ts` and add it to
`src/backends/registry.ts`. Nothing in `src/core/` changes, and
`--backend <name>` selects it.

```ts
export const createMyBackend: BackendFactory = (context) => ({
  id: "my-backend",
  ensureReady: async () => {},
  listModels: async () => [...],                 // CatalogModel[], capabilities included
  resolveModel: async (requested) => ({ providerId: "x", modelId: "y" }),
  startTurn: async (input) => new MyTurn(input),  // must not block until the turn ends
  findTurn: (id) => turns.get(id),
  registerRoutes: (router) => { /* only if the runtime calls back */ },
  shutdown: async () => {}
})
```

What the core guarantees, so a backend never re-implements it:

- **Tool calls.** Call `context.callClientTool({ turnId, tool, args })` and await
  the client's output. The core parks the call, announces it as an OpenAI
  `tool_calls` delta, and resolves your promise from the client's next request.
- **Suspension.** `run`/`resume` receive `signals.suspended`; resolve
  `{ status: "suspended" }` when it settles and the core hands that leg to the
  client. In `resume`, call `signals.releaseToolResults()` once you are ready for
  continued output.
- **Configuration.** Resolve your own settings from `context.options`,
  `context.fileOptions` and the environment with the helpers in `src/config.ts`,
  as `src/backends/opencode/config.ts` does. The core's `ProxyConfig` stays
  generic.

The core is covered by tests that drive it through a fake backend
(`src/core/__tests__/chat-route.test.ts`), which is the quickest way to check a
new adapter's expectations.

## Known limits

- **One turn at a time.** Requests are serialized, because a single OpenCode
  instance runs one agent loop. A request that outlives `REQUEST_TIMEOUT_MS` is
  cancelled, not merely failed, and the next request waits for it to unwind. A
  cancelled turn that does not stop is not overtaken straight away: after
  `QUEUE_CANCEL_GRACE_MS` (ten seconds) the queue refuses requests with `503`
  and names it. That refusal is a window, not a verdict — after
  `QUEUE_FORCE_RELEASE_MS` (one minute) the slot is released whatever the turn
  is doing and the next request is served, because a turn that ignored its own
  cancellation is not going to report back and a proxy that refuses everything
  from then on is worse than one that writes that turn off. Anything the
  abandoned turn still produces is discarded.
- **The line is bounded.** At most `QUEUE_MAX_DEPTH` (eight) requests wait
  behind the running turn, and none waits longer than `QUEUE_MAX_WAIT_MS` (two
  minutes). Past either the proxy answers `503` with a `Retry-After` header
  and nothing is started. Zero turns a limit off.
- **A departed client releases its slot.** A request whose connection closes
  while it is still queued is dropped and never starts; one that has already
  started is cancelled the same way a deadline cancels it, and the slot is held
  until it unwinds. Backend startup is not cancelled — the next request reuses
  it — but a request whose caller left does not spend a turn behind it.
- **A turn per user message.** Conversation history is replayed from the client's
  messages; only a tool exchange reuses its turn. Trailing tool results whose turn
  the proxy no longer holds — expired, cancelled, or from an earlier run — are
  refused with `400 StaleToolResults` rather than folded into a new turn. A turn
  whose resume request is queued is not reaped while it waits, and the
  correlation is re-checked inside the queue slot.
- **Usage is the whole turn's, sent with the answer that completes it.** It
  rides on the finish chunk (and on OpenAI's trailing chunk when
  `include_usage` is set). A response that ends in `tool_calls` carries none:
  both runtimes report a model call's tokens only after its tools answer —
  measured on Codex, nothing arrives while the call is parked — so that leg
  could only offer a partial count. A turn the client never resumes, such as
  a browser agent's forced decision, therefore reports no usage at all.
- **Codex's context window is learned, not listed.** `model/list` carries no
  window, so a Codex model appears in `/v1/models` without `context_length`
  until it has run one turn in this proxy. OpenCode models carry theirs from
  the start.
- **Sources are what the runtime's search consulted.** Codex reports the pages
  it opened and the hits each search returned; the answer is sent the pages it
  links and opened, or the top hits when it did neither. OpenCode reports only
  its tools' text, so a `websearch` result is read for its own result URLs and
  a `webfetch` for the page it fetched — never every link a result quotes.
- **Images ride along as file parts.** `image_url` and `input_image` content parts
  become OpenCode file parts, data URL and all, so a vision model sees them. What
  the model does with them is the model's business: a text-only model is sent the
  attachment and ignores it.
- **The OpenCode plugin needs OpenCode's plugin runtime.** olc links it next to
  the generated plugin; if it cannot be found, tools are dropped from the request
  and a warning names them. Point `OPENCODE_PLUGIN_RUNTIME_DIR` at the
  `node_modules` directory containing `@opencode-ai/plugin` to fix it.
- **Client tools need the server this proxy configured.** A proxy that adopts an
  OpenCode server it did not start told that server nothing: the plugin the
  server has loaded belongs to whoever started it, and points at that proxy's
  bridge endpoint and token. `tool.ids()` cannot tell the two apart, so the
  running server's own config is asked whether this proxy's plugin entry is
  among its plugins. Anything short of a clear yes means client tools are not
  offered to the model at all, with one warning naming the server — a tool whose
  every result is `No client is attached to session …` is worse than no tool.
  Two proxies against one OpenCode server is therefore a single-bridge
  arrangement: give the second one its own server, or none of its tools work.
- **Zen free-tier models refuse proxied turns.** OpenCode's gateway rejects a
  free-tier request that carries per-tool disable flags with `FreeTierError`
  ("can only be used from within OpenCode"), and this proxy always pins the
  runtime's native tools off per turn — an agent that quietly reaches for the
  server's own shell is neither visible nor wanted. Such a refusal is answered
  with `403` and a message naming the model and the working paths (a
  key-backed provider model, or OpenCode's own TUI/Desktop), never a generic
  `502`. Unpinning the tools to satisfy the gateway is not on the table: an
  unlisted tool stays enabled, so dropping the flags would hand the model an
  unsupervised shell.

## Tests

```bash
pnpm vitest run --project packages packages/olc
```

## Build outputs

| Command | Output |
| --- | --- |
| `pnpm proxy:bundle` | `dist/olc.mjs`, one minified ES module, plus `dist/backends/opencode/plugin/` |
| `pnpm proxy:build` | per-file `dist/**/*.js` with `.d.ts` declarations, for embedding the proxy in another program |
| `pnpm proxy:pack` | npm tarball under `build/npm/` with the generated publish manifest |

Both leave the bridge plugin as loose TypeScript files, because OpenCode's own
runtime loads and executes them.
