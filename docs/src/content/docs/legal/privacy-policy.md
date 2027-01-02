---
title: Privacy Policy
description: What Ollama Client processes, where data is stored, and when it leaves your device.
---

Ollama Client is designed as a local-first extension. This policy explains what data is processed, where it is stored, and when it leaves your device.

*Effective date: February 7, 2026.*

## Scope

This policy applies to the Ollama Client browser extension and the documentation pages on this site.

## Data we collect

The extension does **not** run first-party analytics, ad trackers, or telemetry pipelines. The data that exists on your device while using the extension is:

- Chat prompts and model responses generated during use.
- Session metadata (titles, timestamps, branch state).
- Optional uploaded file content for local retrieval workflows.
- Optional images attached to chat messages.
- Optional page content, tab titles/URLs, and selected text when you use browser-context features or when a tool-capable model calls a browser-context tool. For a model without tool support on your computer or local network, the text of the page beside the panel is added to your question, and the page is named above the message box.
- Settings and provider configuration values.
- A bounded local diagnostic event buffer containing technical status codes, request IDs, and timing data, but no prompt or response content.

## Where data is stored

- Local browser storage backed by official sqlite-wasm. Migrated chat history
  uses OPFS; retained legacy profiles use a compatibility blob in IndexedDB.
- Optional ZIP backups stored locally when you export.
- Display and behavior preferences are kept in your browser's sync storage. If browser sync is on, your browser vendor copies them to your other devices. They include the theme, language, keyboard shortcuts, the selected model and its settings with its system prompt, tool switches, sites you excluded or gave their own reading settings, and the custom Ollama address.
- Chats, files, saved prompts, search indexes, API keys, other provider addresses and connectors are never put in sync storage. The extension runs no cloud service of its own.

## Network communication

The extension sends prompts to whichever provider endpoint you configure. Typical local endpoints:

- Ollama (`localhost:11434`)
- LM Studio (`localhost:1234`)
- llama.cpp server (`localhost:8000`)

LAN endpoints are supported when configured by the user. If you point the extension to a remote endpoint, your prompt data will be sent to that endpoint.

The OpenRouter preset sends two static application-attribution headers: the Ollama Client website and application name. It never substitutes the page you are viewing, a chat URL, or another user-specific value into those headers. Your API key remains device-local, but prompts and selected context are processed according to OpenRouter and its routed model provider's policies.

When browser-context tools or image input are used, the extracted context or image data becomes part of the provider request for that chat turn. Local providers receive it locally; remote providers receive it over the configured remote endpoint.

Web search is off until you turn it on. When a model searches, the query goes to the search provider you selected. Unless you turn off **Read the pages it finds**, the extension then requests the top result pages from your device to read their text. Those sites see your IP address. The requests carry no cookies, sign-in or referrer, and never go to local names, such as `localhost` or `printer.local`, or to bare IP addresses.

MCP connectors are optional and none is set up by default. When a model calls a connector's tool, the arguments it writes go to the server you added, and they can contain text from your chat, an attached page or a file. The server's answer is added to the chat and sent to your model provider. Connector credentials stay on this device.

:::caution
Your privacy outcome depends on the provider endpoint you configure, not just the extension code. Review the privacy posture of any non-local endpoint before using it for sensitive prompts.
:::

## Permissions

The extension requests browser permissions for chat UX, optional page extraction, and provider connectivity:

- `storage` — settings and local state.
- `tabs` and content-extraction-related permissions.
- Network / host permissions to reach configured provider endpoints.
- `declarativeNetRequest` (Chromium) or `webRequest` and `webRequestBlocking` (Firefox), used only to remove the `Origin` header from the extension's own requests to providers you configured. Requests made by websites are not changed.
- `favicon` (Chromium), used to show site icons your browser has already saved. The extension does not ask websites for them.

## Retention and user control

- You can delete chats and associated local artifacts from the UI.
- You can disable RAG and related indexing features.
- You can disable browser tab access from settings or the composer's More button.
- You can reset storage and configuration from the settings page.
- Diagnostic events expire after seven days, are capped at 200 records, and can be cleared from **Help → Diagnostics & support**.

Diagnostic support bundles are generated and previewed locally. They exclude chats, prompts, responses, uploaded files, page content, embeddings, API keys, headers, cookies, browser history, and full provider endpoints. The extension never uploads a support bundle automatically; you choose whether to copy, download, or share it.

## Security notes

- Do not expose provider APIs publicly without access controls.
- Treat LAN endpoints as sensitive infrastructure.
- Review provider privacy policies for any non-local endpoints.

## Policy changes

This policy may be updated as the architecture evolves. The latest version is always published at this URL.

## Contact

Questions: [shishirchaurasiya435@gmail.com](mailto:shishirchaurasiya435@gmail.com)

---

© 2026 Ollama Client. Local-first by design, with endpoint behavior controlled by the user.
