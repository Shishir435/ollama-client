---
title: Architecture
description: How Ollama Client connects its browser UI, providers and local storage.
---

Ollama Client runs a browser extension that sends model requests directly to the selected local or remote provider. The [TypeScript reference](/reference/) documents the implementation interfaces.

## Entry points

WXT builds the side panel, settings page, background worker and content scripts from `src/entrypoints/`. Ordinary pages load a small selection detector. The extension injects the selection UI or page extractor on demand to keep their dependencies off page startup.

The chat in a full tab is the side panel page at `sidepanel.html?view=tab`, with the open chat in the address. Every open chat page tells the others when it writes to the history, and follows an answer another one started through the same reconnect path a restarted worker uses.

## Data flow

The side panel opens a stream through the background worker. The worker resolves the model's configured provider, builds the requested context and streams the response back. The worker owns turn durability, including cancellation and reconnect. When a model calls tools, the worker applies approval policy and checkpoints the loop before waiting for the user.

## Provider RPC boundary

Configuration and model-management operations use a versioned request and response protocol. The registry defines which callers may invoke a method. Long-running requests propagate cancellation to the provider. Streaming uses ports so a chat can deliver partial results and reconnect to a durable turn.

Provider-specific behavior stays behind adapter interfaces. A remote service can be usable even when it has no model catalog, so users can enter model IDs directly. See the [provider setup guide](/guides/provider-setup/) for supported protocols.

## Storage architecture

SQLite holds chat history behind one database owner. Chromium hosts the worker in an offscreen document and Firefox uses the background page. A single writer lets message-tree edits and their session pointers commit together. Retrieval vectors, knowledge sets and settings history use IndexedDB. Settings use browser extension storage and sync only when their storage descriptors permit it.

The database owner may select a legacy storage backend during migration recovery. This keeps the database format and repository interfaces consistent across the two backends. Portable backups move through the extension's own export and import flows.

## Retrieval and tools

Local retrieval combines keyword and vector matches, then leaves out passages with little relation to the question. The context builder can include browser and file context the user selects. Provider capabilities, per-chat configuration and approval policy determine which tools are available. Keyless web search adapters parse HTML in the service worker without DOM APIs. See [context and tools](/guides/context-and-tools/) and [privacy](/concepts/privacy/) for data boundaries.

## Tradeoffs

A background worker lets generation continue independently of the panel, at the cost of explicit recovery when Chromium suspends it. Provider portability comes with uneven support for model lifecycle operations. Local retrieval keeps indexing on device and shares the browser's memory and execution limits.
