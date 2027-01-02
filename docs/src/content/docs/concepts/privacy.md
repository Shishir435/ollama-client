---
title: Local-first privacy in Ollama Client
description: How Ollama Client stores chats, files, settings, permissions, and model requests for private local AI workflows.
---

Ollama Client is designed around local-first AI chat. The extension stores user
data in browser storage and sends prompts only to the provider endpoint you
configure.

## What stays on your device?

These data types are stored locally by the extension:

- Chat sessions and messages
- Uploaded-file metadata and local retrieval indexes
- Knowledge sets and embeddings
- Provider settings and model mappings
- Provider-opaque continuation blocks needed to resume signed or encrypted reasoning
- Web-search configuration
- Browser permission state and feature settings
- A bounded, seven-day local diagnostic event buffer containing technical codes and timing only

Chat history is a SQLite database in the browser's private file system (OPFS).
Profiles from old versions that could not be moved keep it in IndexedDB. The
search index and knowledge sets use IndexedDB.

Display and behavior preferences go through your browser's own sync if it is on.
See the [privacy policy](/legal/privacy-policy/#where-data-is-stored) for the
list.

Some reasoning-capable remote providers return signed or encrypted continuation
blocks that must be echoed back unchanged during tool use. This is part of the
[Anthropic extended-thinking](https://platform.claude.com/docs/en/build-with-claude/extended-thinking)
and [OpenRouter reasoning](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens)
protocols. Ollama Client stores those opaque blocks locally with the related
assistant message, separately from the reasoning text shown in the UI. They are
never rendered or written to diagnostic logs. Because they are part of chat
continuity, they are included in chat-history backups alongside the messages
they belong to.

## What can leave your device?

Prompt data leaves your device only when needed for the provider you choose.

If your provider is local, such as Ollama at `http://localhost:11434` or LM
Studio at `http://localhost:1234/v1`, requests stay on your machine. If you
configure a remote OpenAI-compatible server, prompts and selected context are
sent to that remote server.

The OpenRouter preset uses its OpenAI-compatible endpoint and adds only static
Ollama Client application-attribution headers. It does not send the URL of the
page you are viewing as attribution. OpenRouter can route requests to other
model providers, so their retention and processing policies also apply.

Optional web search contacts the provider you choose: your own SearXNG server,
Tavily, Brave Search, Ollama, Keenable, Exa, Kagi, Perplexity, Firecrawl,
Serper, Jina AI, Bing or Sogou. It then reads the top results from your device,
unless you turn that off.

An MCP connector you add receives what the model passes to its tools, which can
include text from your chat or an attached page.

## Browser permissions are explicit

Browser features such as tab access, recently closed sessions, screenshots, and
downloads are controlled through extension permissions and visible settings. The
model-tools inventory in **Privacy & permissions** shows which tools are
available and why.

## Page and tab context are scoped

Ollama Client can read current-page or tab context only when the related setting
and browser access allow it. Excluded and unreadable URLs are filtered before
content is used for chat or model-callable tools.

To read a list that loads as you scroll, the extension scrolls the page, may
press its "Load more" button, and returns it to where it was. It presses nothing
else.

Once you use a page in a chat, later questions in that chat can read it again
while the tab still shows it. To recognize the page, the chat keeps a hash of
its address and title, never the address itself. Unticking a tab stops the
chat from reading its pages again until you use them again; the chat remembers
that with the same kind of hash. Turning off the chat's **Page & tab context**
switch stops all of this.

A model without tool support gets the page beside the panel with each question,
only when it runs on this computer or your own network. The page is named above
the message box, where the **X** keeps pages out of the chat.

**Find on this page** follows the same access setting and excluded sites, also
for pages embedded in the page. It reads the page with a model inside the
extension. For other languages it uses the search model you chose, but only if it
runs on this computer. Neither the page nor your search is saved or sent anywhere
else.

## Uploaded files and local RAG

Uploaded files are processed locally for retrieval. The extension can store
chunks and embeddings in browser storage so future chats can retrieve relevant
context.

## Web search is optional

Web search is off unless configured. When enabled, the model can use the selected
web-search backend through the tool system. API keys are stored locally and are
not logged by the extension.

By default the extension then opens the top results to read what they say. Your
device requests those pages itself, without cookies and without a referrer, so
the sites see your IP address. Only public addresses are opened, never one on
your own network, and excluded sites are skipped. Turn off **Read the pages
it finds** in the web search settings to stop this.

## Diagnostics stay local

The extension records up to 200 content-free diagnostic events for seven days,
with a hard serialized-data ceiling of about 128 KiB. Events are batched before
device-local browser storage writes to avoid write amplification. The pending
in-memory batch is separately capped at 50 events and about 32 KiB serialized.
Events can include an operation name, request ID, status, duration, retry state,
and support code. They cannot include prompts, responses, file or page content,
credentials, headers, full endpoints, cookies, or browser history.

In **Help → Diagnostics & support**, you can run local self-tests and preview
the complete support bundle before copying or downloading it. Nothing is
uploaded automatically. Clearing diagnostic history removes the local event
buffer.

## Reset and backup

The Data & backup settings let you export or reset local data. Reset maps include
provider configuration and API keys so a provider reset removes stored secrets.

## FAQ

### Is Ollama Client private by default?

It is local-first by default. Privacy still depends on the provider endpoint and
optional features you enable.

### Does Ollama Client index browser history automatically?

Browser knowledge features are optional and permission-gated. Keep them disabled
if you do not want browser history or bookmarks available for local retrieval.

### Where should I check permissions?

Open **Privacy & permissions** in settings. It shows browser permissions, tool
families, and per-model tool availability.
