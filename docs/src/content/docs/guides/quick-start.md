---
title: Use Ollama in Chrome or Firefox
description: Connect the Ollama Client browser extension to a local model, send your first chat, and ask questions about a webpage or PDF.
---

Use Ollama from a browser side panel. Start Ollama with a chat model installed,
connect the extension, and send a message. LM Studio and llama.cpp also work.
Install the extension for
[Chrome, Edge, or Brave](https://chromewebstore.google.com/detail/ollama-client-chat-with-l/bfaoaaogfcgomkjfbmfepbiijmciinjl)
or [Firefox](https://addons.mozilla.org/en-US/firefox/addon/ollama-client/).

## 1. Start your provider

Choose the provider you already use. If you have an API key for OpenAI, Anthropic
or OpenRouter instead, skip to step 2.

### Ollama

Start Ollama and install a chat model if you have not already:

```bash
ollama serve
```

If `ollama serve` is running in your terminal, run this in a second terminal:

```bash
ollama pull qwen2.5:3b
```

Ollama usually runs at `http://localhost:11434`.

### LM Studio

Open LM Studio, download a chat model, then start its local server. LM Studio
usually uses `http://localhost:1234/v1`.

### llama.cpp

Start `llama-server` with a model file and an explicit port, for example
`llama-server -m model.gguf --port 8000`. Then use `http://localhost:8000/v1`.

For another provider, see [Provider Setup](/guides/provider-setup/).

## 2. Connect the extension

Click the Ollama Client icon to open the side panel (the sidebar in Firefox). If setup detects a running
Ollama with a chat model, choose **Start with** the suggested model to get a test
reply. Otherwise setup asks where your AI should run:

- **On this computer**: choose Ollama, LM Studio or llama.cpp. If it is not
  running yet, setup connects by itself once you start it.
- **With an API key**: choose OpenAI, Anthropic or OpenRouter and paste your key.
  The key is tested before it is saved.

You can change this later under **Settings → Providers & models**.

If the connection fails, follow [Ollama CORS troubleshooting](/guides/troubleshooting/ollama-cors-error/)
or the relevant section in [Provider Setup](/guides/provider-setup/).

## 3. Choose a model and chat

Choose an installed chat model from the model menu, then send a message. The
answer appears in the side panel, and the chat is stored in your browser.

For more room, press **Open in tab** at the top of the panel, or right-click the
toolbar icon and choose **Open chat in tab**. The tab and the panel share the same
chats, and an answer that is still being written shows in both. In a tab, “this
page” means the web page you last looked at in that window; its name is shown
above the message box. If your browser cannot open the side panel, the chat opens
in a tab.

## Ask about a webpage

1. Open a regular webpage and start a new chat in the side panel.
2. Choose **Summarize this page** to attach the current page and fill the composer.
3. Review the attached page, then send. Try “Give me three key points from this page.”

For an open PDF with selectable text, open **More** in the composer. Turn on
**Page & tab context** if needed, then select the PDF tab and ask a question.
You can also attach a local PDF with the paperclip. Try “What does this PDF say
about the main finding? Cite the page.” New installs use bundled embeddings for
local file search.
See [Chat with a PDF locally](/guides/chat-with-pdf/) for a sample document and
a page citation you can check.

## Common questions

### Does this require OpenAI?

No. You can chat with local providers without an OpenAI account. Remote
providers send the prompt data needed for a request to the endpoint you chose.

### What if the model list is empty?

Check that the provider is running, the address is correct, and a chat model is
installed. Some compatible servers do not publish a model list; see
[Provider Setup](/guides/provider-setup/#endpoints-that-do-not-list-models).

### Why do tools not work?

Tool calling depends on the selected model. Check the model's capabilities and
the enabled tools under **Privacy & permissions**. Web search also needs to be
enabled under **Settings → Web** with a backend
configured, and switched on for the chat with the **More** button in the composer.

For more answers, see the [FAQ](/about/faq/).
