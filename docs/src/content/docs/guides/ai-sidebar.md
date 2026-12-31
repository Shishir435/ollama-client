---
title: AI sidebar for any web page
description: Ask about the page you are reading from a browser sidebar, with a local Ollama model or your own OpenAI, Anthropic or OpenRouter key.
---

Ollama Client is a free, open-source AI sidebar for Chrome, Edge, Brave and
Firefox. It opens beside the page you are reading. You choose which model
answers.

## Choose where the AI runs

| You have | What happens to your messages |
|---|---|
| Ollama, LM Studio or llama.cpp on this computer | They go to that program on your own machine. |
| An API key for OpenAI, Anthropic or OpenRouter | They go from your browser to that provider, on your account. |

There is no Ollama Client account, and no server of ours in between. An Ollama
`:cloud` model is the exception to the first row: Ollama sends those requests to
its own service.

[Quick start](/guides/quick-start/) covers the setup.

## Ask about the page

1. Open the page you want to ask about.
2. Click the Ollama Client icon to open the sidebar.
3. Start a new chat and choose **Summarize this page**, or type your own
   question after the page is attached.

The sidebar reads the page that is open in your browser, so it also works on
pages you are signed in to. Try:

- "Give me three key points from this page."
- "What does this say about pricing?"
- "Explain the second section in simple words."

The answer names its sources. Point at one to see the passage it came from.

### Summarize a long article or video

Type "summarize this page" or "summarize this video", or choose **Summarize this
page**. A long article or a video with captions is read in parts, up to about
ten minutes of speech each. The main points of a part appear as soon as it is
read, and a short overview goes on top at the end. This way a small model covers
an hour of video from start to finish.

- In a video summary, click a time to play the video from there.
- In an article summary, click the arrow after a point to go to its place on the
  page.
- Ask for another language or a shape in the same message, such as "summarize
  this video in Hindi" or "summarize this page in 5 bullet points".

Follow-up questions search the whole page or video for the passages that match.

### See what was read

The page is shown by name above the message box. Click the eye beside its name
to open the text that will be sent. When something was left out, you see
**Article only** or a percentage there instead of the eye. An article is read
without the menus, comments and other stories around it. A percentage says how
much of the page's words are in the text. Choose **Read the whole page** to send
the rest too. Front pages, shops and lists are read whole from the start, without
menus and footer.

## Find something on the page

When you only need to find a passage, you don't need a chat model:

1. Click **Find on this page** in the sidebar, or right-click the page and choose
   **Find on this page**.
2. Describe what you are looking for, for example "can I get my money back".
3. The matching passages are marked in the page. Press the down and up arrow keys
   to go through them.

Passages that contain exactly what you typed are all listed, from the top of the
page to the bottom, then any in embedded frames. Passages with a similar meaning
follow, best match first.

It finds passages that mean the same even when they use other words. The page is
read on your device and nothing about it is saved.

- **PDFs** with selectable text are searched too. Click a match to open its page.
- **YouTube videos** with captions are searched by what is said. Click a match to
  play the video from there.
- **Other languages** need a search model that reads many languages, such as
  EmbeddingGemma in Ollama on this computer. Choose it in **Settings → Files &
  memory**. Without one, only passages that share your words are found.

## Ask about more than one page

Open **More** in the message box and pick several tabs, then ask the model to
compare them. PDFs with selectable text and files from your computer work too.
See [Context, images and tools](/guides/context-and-tools/) and
[Chat with a PDF locally](/guides/chat-with-pdf/).

## What it cannot read

- Browser pages such as `chrome://settings`, and the extension stores.
- Sites you exclude in Settings.
- Scanned PDFs without selectable text.

## Common questions

### Is it free?

Yes. The extension is free and open source. Local models cost nothing per
message. With an API key, you pay that provider for what you use.

### Do I need Ollama?

No. LM Studio, llama.cpp or an API key work on their own.

### Can I use it without the internet?

Yes, with a local model that is already downloaded. Web search and hosted
models need a connection.
