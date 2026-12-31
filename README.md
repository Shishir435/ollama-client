# Ollama Client

A local AI sidebar for any web page. Ask about what you are reading with Ollama, LM Studio, llama.cpp or your own API key. Your chats, files and embeddings are stored on your machine.

<p>
  <a href="https://chromewebstore.google.com/detail/ollama-client/bfaoaaogfcgomkjfbmfepbiijmciinjl">
    <img alt="Chrome Web Store" src="https://img.shields.io/chrome-web-store/v/bfaoaaogfcgomkjfbmfepbiijmciinjl?label=Chrome%20Web%20Store&style=for-the-badge&logo=googlechrome" />
  </a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/ollama-client/">
    <img alt="Firefox Add-on" src="https://img.shields.io/amo/v/ollama-client?label=Firefox%20Add-on&style=for-the-badge&logo=firefoxbrowser" />
  </a>
  <img alt="License" src="https://img.shields.io/badge/License-MIT-111827?style=for-the-badge" />
</p>

<img alt="A question about the open article, answered in the side panel by a local model" src=".github/screenshots/ask-the-page.png" width="800" />

[Docs](https://www.ollamaclient.in/) · [Provider setup](https://www.ollamaclient.in/guides/provider-setup/) · [Privacy](https://www.ollamaclient.in/legal/privacy-policy/) · [Issues](https://github.com/Shishir435/ollama-client/issues)

## Get started

1. Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/ollama-client/bfaoaaogfcgomkjfbmfepbiijmciinjl) (Chrome, Edge, Brave) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/ollama-client/).
2. Start a model server — Ollama, LM Studio or llama.cpp. For Ollama, [`olc`](#olc-cli-optional) does the setup for you.
3. Open the side panel, pick a model, chat. No local server? Choose OpenAI, Anthropic or OpenRouter in setup and paste your API key.

## Features

- **Streaming chat** in the side panel, the Firefox sidebar or a full tab, with stop, edit-in-place, branching, tags, export, print and backup.
- **Providers:** Ollama, LM Studio and llama.cpp built in; vLLM, LocalAI, KoboldCPP or any OpenAI-compatible server, and Anthropic, as custom providers.
- **Local RAG** over your files: hybrid keyword + vector search, with offline embeddings bundled in the extension.
- **Browser context:** attach tabs, selected text, files or images; tool-capable models can read the current tab and open tabs themselves. A local model without tool support gets the page you are on with your question.
- **Summaries** of long articles and videos, read part by part from start to end.
- **Find on this page** by meaning, with a model that runs in the extension. No chat model needed.
- **Web search** (optional) through your own SearXNG server or a provider such as Tavily, Brave, Exa or Kagi.
- **Vision** for models that support images.
- **Selection button:** send highlighted text on any page straight to chat.
- **Privacy screen:** see everything stored, back it up, or wipe it. No telemetry.

## Video notes

With page access enabled, open **More → Video notes** beside a YouTube video or a Udemy or Coursera lecture. Search captions locally, then choose **Summary and chapters** or ask a question. When the player exposes timestamps, you can jump to a passage and limit the request to captions starting within a time range. The end time is exclusive. Search filters the list only.

Summaries and generated chapters follow the speaker’s language. The default prompt asks for conversational Roman Hinglish when the speaker mixes Hindi and English, even if the captions spell English phrases in Devanagari. Mostly Hindi speech stays in Devanagari with English technical terms. Questions use the language you ask in unless you request another.

Use the pencil beside **Summary and chapters** to edit the prompt for all videos on this device. **Save** stores the override in IndexedDB. To remove it, choose **Reset to default** and **Save**. This leaves questions and original chapter titles unchanged.

For YouTube, open **YouTube chapters** above the transcript to jump to the original sections. Summaries start with a short overview, then add a few bullets under each original chapter title and timestamp. If no chapters are available, the model writes sections labelled as AI-generated, about one every three minutes.

The selected model receives the chosen excerpt on request. Long summaries may use multiple requests. Notes stay in the open panel. **Export notes** saves a Markdown file named after the video. Export before leaving the panel. Videos without accessible captions cannot be transcribed yet.

## Workspaces

Open **Chat Sessions → New workspace** to group conversations, choose a preferred model, and set instructions. Select a knowledge set to share its documents or create a separate one. **Saved pages** keeps links on this device. Saving a link does not attach its contents to a prompt.

Workspace chats skip shared chat memory. **Local inference only** accepts browser models and loopback endpoints, rejects cloud-tagged models, and turns off model tools, automatic file indexing and knowledge retrieval. Use a trusted model server because a local proxy can still forward requests.

Workspace preferences, saved links and chat assignments stay in this browser profile and are excluded from portable settings backups. Moving a chat changes the rules for future turns. Deleting a workspace returns its chats to Default and keeps its files and knowledge set.

## Browser support

| Feature | Chrome / Edge / Brave | Firefox |
| --- | :---: | :---: |
| Chat, providers, history | ✅ | ✅ |
| Local RAG and offline embeddings | ✅ | ✅ |
| Images, web search, tab tools | ✅ | ✅ |
| Selection button | ✅ | ✅ |
| Tab groups | ✅ | optional permission |
| Minimum version | 116 | 114 |

## Providers

| Provider | Default endpoint |
| --- | --- |
| Ollama | `http://localhost:11434` |
| LM Studio | `http://localhost:1234/v1` |
| llama.cpp (`llama-server`) | `http://localhost:8000/v1` |
| OpenAI-compatible | your URL |
| Anthropic | `https://api.anthropic.com/v1` |

Models with no saved provider mapping route to Ollama. See the [capability matrix](https://www.ollamaclient.in/concepts/provider-matrix/).

## olc CLI (optional)

`olc` starts or reuses Ollama with extension access already configured, so you skip setting `OLLAMA_ORIGINS` by hand. It needs Node.js 22.12+.

```bash
curl -fsSL https://ollamaclient.in/olc.sh | sh     # macOS / Linux
```

```powershell
irm https://ollamaclient.in/olc.ps1 | iex          # Windows
```

These run the install script straight from the site without checking it first. To pin a release and verify its checksum before anything runs, use the [verified install](https://www.ollamaclient.in/developers/#install-without-piping-to-a-shell).

Then:

```bash
olc                # Ollama with extension access
olc --lan          # also reachable from your trusted network
olc -b codex       # Codex as an OpenAI-compatible provider on :8083
olc -b opencode    # OpenCode on :8084
olc -b fm          # Apple's on-device model on :8085 (macOS 27)
olc -b laya        # Laya decision API on 127.0.0.1:8086
olc -b searxng     # local web search on 127.0.0.1:8080
olc list           # running Ollama, proxy, and Docker services
olc --help
```

Add the Codex, OpenCode or Apple endpoints in the extension as a custom OpenAI-compatible provider at `http://127.0.0.1:<port>/v1`.

<details><summary>Check the installed olc version</summary>Run <code>olc --version</code> and compare it with the release you expect.</details>

Laya runs locally at `http://127.0.0.1:8086/v1/systemone` (use `olc -b laya --port <port>` if needed). To change its port, remove the container with `olc -b laya rm`, then start it with the new `--port`; the model cache is preserved.

## Private web search

Run [SearXNG](https://docs.searxng.org/) through olc. Docker Desktop or Docker Engine with the Compose v2 plugin must be installed and running; olc creates the local config and starts SearXNG with Valkey without a repository clone or downloaded setup files:

```bash
olc -b searxng
olc -b searxng status
olc list
olc -b searxng stop            # pause; preserve containers and data
olc -b searxng rm              # remove containers; preserve config and data
olc -b searxng rm --purge-data # delete SearXNG data and managed config
```

Set `http://localhost:8080` in Settings → Web search. If port 8080 is occupied, start it with `olc -b searxng --port 18080` and use `http://localhost:18080`. SearXNG listens on `127.0.0.1` only. `stop` pauses its containers; `rm` removes them while preserving config and data volumes. Add `--purge-data` to `rm` to delete those too. If the Compose file was customized, purge leaves it, `.env`, and settings (including the SearXNG secret) in place so user-added services are not orphaned; those services and volumes are left untouched. The CLI prints the retained config files. Manage or stop added services with the customized Compose file, then inspect the directory before cleanup. Remove only listed OLC config files if they are no longer needed, and preserve all other files and directories because they may contain user data. Fresh olc installs use a pinned SearXNG image; existing `.env` version selections are preserved. Search results depend on upstream engines, which may rate-limit or challenge requests. Brave and Tavily need only an API key.

## Privacy

Local providers keep everything on your machine. A remote provider sees what you send it, and a remote search provider sees your queries. Chat history, files and embeddings are stored locally. Diagnostics are content-free and never uploaded. Don't expose a model server to the internet without authentication.

## Development

```bash
git clone https://github.com/Shishir435/ollama-client.git
cd ollama-client
pnpm install
pnpm dev            # Chrome
pnpm dev:firefox    # Firefox
```

Run `pnpm verify` before a PR. See [CONTRIBUTING.md](./CONTRIBUTING.md), [the architecture guide](https://www.ollamaclient.in/concepts/architecture/), and [tools/README.md](tools/README.md) for commands.

## License

[MIT](./LICENCE)
