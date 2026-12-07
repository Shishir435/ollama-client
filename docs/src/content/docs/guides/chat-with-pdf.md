---
title: Chat with a PDF locally using Ollama
description: Ask Ollama about a text-based PDF in Chrome or Firefox, open page citations, and handle scanned PDFs.
---

Use Ollama Client to ask questions about a PDF from the side panel in Chrome
or Firefox. With a local Ollama model selected, the extension extracts text in
your browser and sends the relevant text to your local model. Follow
[Quick Start](/guides/quick-start/) to connect Ollama and send a first chat.

## Attach a PDF and check the citation

1. Open a new chat, choose your local Ollama model, and use the paperclip to
   attach a PDF with selectable text. To follow this example, download the
   [two-page sample PDF](https://raw.githubusercontent.com/Shishir435/ollama-client/f5439508a8ae8592339e016be618d04bd4df4e51/e2e/chromium/fixtures/pdf/text.pdf).
2. Wait for the attachment to finish reading. Ask: “Which protocol does the
   report mention? Cite the page.”
3. The sample mentions the **zephyr protocol on page 2**. When the model
   includes a document citation, click it to open the source preview and
   check that it points to page 2.

For a PDF already open in a browser tab, open **More** in the composer. Turn
on **Page & tab context** if needed, then select the PDF tab. Ask your question
once the tab shows that it has been read. To read a PDF from a local file URL, give
the extension access to file URLs in your browser settings, or attach the
file with the paperclip.

## If the PDF is scanned or unreadable

Try selecting and copying a line in your PDF viewer. If you can only select
the whole page like a picture, the PDF may be a scan. Ollama Client reads the
text layer and does not perform OCR on PDFs. Run OCR with a local tool, save
a copy with selectable text, then attach that copy.

Password-protected PDFs require an unlocked copy. If the file exceeds the
limit shown by the extension, attach a smaller extract with the pages you
need. See [browser context and files](/guides/context-and-tools/) for file
handling and data boundaries.
