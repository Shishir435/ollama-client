# Changelog

All notable changes from Chrome Web Store releases are documented in this file.
GitHub-only release-candidate changes are consolidated into the next version
published on the Chrome Web Store.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.16.2]

### Added

- Web search reads the pages it finds. The model gets the passages that answer
  the question from the top results, not only their two-line summaries, and the
  sources show which pages were read. The pages are requested from your device
  without cookies; excluded sites are skipped, and a switch in the web search
  settings turns it off.
- Endless feeds, long lists and pages with a "Load more" button are read past
  what is on screen, including lists that remove rows as you scroll. Test lists
  of 200 rows are read in full; before, 9 to 40 rows were. If a feed goes on, the
  page preview offers to keep reading.

- When a search provider refuses a search or answers something else, the chat
  offers another one, and you can add its key without leaving the chat.
- Find on this page searches PDFs and the captions of YouTube videos. Click a
  match to open its page or play the video from there.
- Find on this page finds by meaning in other languages when a multilingual
  search model, such as EmbeddingGemma, runs on your computer.
- Saved prompts that contain `{{selection}}` appear in the toolbar for selected
  text.
- An answer that stopped at the model's length limit says so and offers Continue.
  Before, it looked finished.

### Changed

- The first answer about a long page starts sooner: on a page of 96,000
  characters the search before the answer took 3.6 seconds, where it was 7.9.
  Questions that share few words with the page take as long as before.
- The preview of HTML and pictures an answer contains no longer runs scripts, and
  cannot load anything from the web.
- A seed of -1 means a random one, and "Keep the model loaded" accepts the times
  Ollama does.
- Settings, Files & memory uses plainer names, and the chat box says where a
  message goes and how full the model's window is when there is room.

- Ollama cloud models that need no subscription say "Uses credits" instead of
  "Free", as Ollama charges for each request.
- Settings, Models lists the providers you use. If more than three are turned
  off, they are folded into one row.
- New installs start with Tavily's web search, which needs a free key, instead of
  Bing. "Set up web search" under "More" in the chat box asks for it. Bing
  answered automated searches mostly with unrelated pages. It can still be
  selected, and your current choice stays as it is.
- Web search can be turned on for a chat whose model uses tools through the
  fallback.
- Search results that have nothing to do with the question are no longer used,
  and the answer says that the search found nothing useful.
- Pages are ready sooner: about half a second for a short page and one and a half
  for a long one, where it was 3 and 9 seconds. The settings for scroll depth and
  waiting apply only to the other scrolling methods now.
- Adding files is up to twice as fast and takes less memory, as the built-in
  search model uses several processor cores in one worker (Chrome and Edge).
- Rewrite, Shorten, Fix grammar and Translate on selected text start at once with
  Ollama models that would think first. A level you set for the model is kept.
- Searching a page again with Find on this page does not read it again while the
  panel is open.
- The side panel reads its settings from storage about a third as often when it
  opens, and typing a message no longer redraws the chat.
- Long chats scroll and open faster. Each answer kept a full model menu ready in
  the background; it now loads when you click it.
- After an answer, only the new messages are added to chat memory. Before, the
  whole chat was often processed again, which took longer with every message.
- The toolbar on selected text appears once you finish selecting, instead of
  being redrawn while you drag.
- Follow-up questions about the same page start sooner with local models. The
  page's text stays where the model first read it, instead of being read again.
- The descriptions of the built-in tools are about a fifth shorter, so models
  that use tools have less to read before they answer.

### Fixed

- Questions about a page no longer end with "exceeds the model context window" in
  small windows. Pages, files, memory and tool results take the room the model
  has left, counted in tokens, so pages in Chinese or Hindi fit as well.
- A question that starts with "ok" or "great", such as "ok, what is the refund
  window", keeps the open page.
- Restoring a backup restores your knowledge sets, and an answer that is still
  being written can no longer overwrite a restored message.
- "Always allow" is not offered for a tool when the question brings text from a
  page, a file or a search.
- The approval for a tool shows everything the call will send.
- Models that use tools through the fallback no longer lose text that only
  mentions a tool call, and a call they only considered while thinking is not run.
- Chats stay available when the old database cannot be checked before it is moved.
- Claude models that refuse a temperature or a thinking budget are no longer sent
  one by default.
- "Compact" is offered only when there is an earlier message to shorten.
- A green box no longer appears on YouTube while a video is read.
- The first start saves the chosen model once. Before, each part of the side
  panel saved it again, which could reach Chrome's limit on synced writes and
  make the next settings change fail.
- An API key saved for a custom Ollama server is sent to it. Before, it was
  saved but never used, so a server behind a login refused every request.
- Chats imported without "Also add to memory" stay out of memory. Before, they
  were added a few seconds after the side panel opened. To remove chats that were
  already added, clear chat memory in Settings.
- While one chat is answering, other chats no longer look busy, and Stop or
  Escape there no longer ends the answer. Sending in another chat says what it
  is waiting for and keeps your text.
- Regenerate works on messages from an imported chat. Before, it always said the
  original sources were unavailable.
- Older messages you scrolled up to stay in place when you switch tabs and come
  back, or edit or delete a message.
- When a model asks to use a tool a second time in one answer, the approval
  always appears and describes the right action. With servers that send tool
  requests without an id, it did not appear and the answer waited forever.
- If the browser stops the extension's background process during an answer, the
  side panel picks the answer up again, or ends it. Before, it waited forever.
- A tool that was interrupted is not run a second time when the answer resumes,
  unless it only reads.
- Resetting a tool's permission also ends "Allow for this chat".
- A question typed in the address bar while a chat is answering is sent
  afterwards instead of being lost.
- Text you dictated no longer comes back in the message box after you send it.
- The screenshot tool captures the window you asked from, not another one you
  have switched to since.
- Opening the speech settings no longer replaces your saved voice.
- A thumbs up on an answer no longer ranks its sources lower.
- Restoring a backup leaves the search data alone when its chats could not be
  restored.
- Changed keyboard shortcuts work at once in open panels.
- Saving a temporary chat keeps the tabs you selected.
- Tool requests from OpenAI-compatible servers that leave out `index` are run
  instead of ignored.
- `olc` keeps running when Codex stops during a tool call.
- Web pages can no longer read or press the toolbar on selected text, which shows
  your saved prompts and the answers.
- An approval card names the tool that is asking, and a tool asks each time, also
  with servers that number their calls afresh in every round. Before, the card
  could show an earlier tool, and a second request could wait forever.
- A tool call whose arguments are cut off or damaged is sent back to the model
  instead of running with none, and arguments sent as text are read.
- Servers that leave out the space after `data:` no longer seem to answer nothing.
- The first answer of a new chat no longer stays invisible while it streams from
  a fast model.
- An answer interrupted by the browser keeps its text when starting it again
  fails, and offers Continue.
- A deleted message no longer comes back when the side panel closes within the
  Undo time.
- Deleting a chat stops the answer still being written in it.
- Restoring a backup made during an answer or a model download no longer asks the
  question again or restarts the download.
- Editing a saved prompt keeps the spaces you type and lets you clear the text to
  write it anew. Changes are saved when you leave a field.
- Auto cleanup no longer deletes the text of files you added.
- Summarizing several files reads some of each instead of only the first.
- A file with too much text is refused at once, not after minutes of indexing.
- Connector tools may take two minutes, as intended, not one.
- Very long pages are read up to three times as fast and no longer freeze the tab
  for several seconds.

## [0.16.1]

### Added

- Summaries of long pages and videos cover all of them. A long article or an
  hour of video is read part by part, and each part's main points appear as soon
  as they are written, with a short overview on top at the end. This works with
  small models too. Before, only a few passages of a long page reached the
  model.
- In a video summary, click a time to play the video from there. In an article
  summary, click the arrow after a point to go to its place on the page.
- Asking to "summarize this page" or "summarize this video" reads the page
  beside the sidebar, without attaching it first and with any model.
- A long page shows its length, in words or minutes, before you send. If part of
  it will be left out, a notice says how much and opens the setting to change.
- Summarizing shows what is happening: reading the page or the video's captions,
  which part of how many is being read and its place in the video, then writing
  the overview. A part that got no summary is named at the end.
- Ask in Hindi, German or Chinese about an English page and the extension offers,
  once, a search model that reads many languages. The built-in one mostly reads
  English: it found the right passage for 30% of Hindi questions about English
  pages, EmbeddingGemma in Ollama for 98%. Settings recommends it and can
  download it for you.
- Models without tool support can answer about the page beside the sidebar. The
  page's name shows above the message box, with an X to keep pages out of the
  chat. This happens only with models on your computer or your own network, never
  with cloud models.
- **Explain** on selected text uses the paragraph around it, so "cliff" in a text
  about share options is explained as that and not as a rock face.
- llama.cpp models that support tools can use them. The extension asks the server
  what the loaded model can do.

### Changed

- When a model reads a page too long for it with a tool, it gets the passages
  that match your question instead of the start of the page.
- When earlier messages or page text were left out of an answer, the notice
  opens the setting that caused it.
- With EmbeddingGemma, BGE-M3 and other multilingual search models, questions in
  German, Spanish and similar languages rely more on meaning than on shared
  words, and find the right passage of an English page more often.
- Follow-up questions about a page are searched much faster with a search model
  from Ollama or LM Studio. The extension paused after every five passages, even
  ones it had already read.
- Questions about long pages, videos and files find the right passage more often.
  After a search, the model that ships with the extension compares the 20 best
  passages with your question word by word and puts the closest ones first. It
  runs on your device and takes about a second. This applies to questions in
  English; others are searched as before.

### Fixed

- Follow-up questions in a workspace or with your own knowledge set are searched
  for what you asked. With a small model the search often ran on the model's
  "Here are a few ways to rephrase…" instead, and found the wrong passages.
- Hindi and other non-Latin files and pages are searched by their words when the
  search model only reads English, whichever it is. With `mxbai-embed-large` or
  `nomic-embed-text`, the right passage was missed for about one Hindi question
  in four.
- Ordinary questions are answered again when you have saved chats. With a model
  without tool support, passages of unrelated old chats made it reply that it
  did not know.
- **Regenerate with a different model** asks the provider you picked when two
  providers have a model with the same name.
- Escape in the `/` menu closes the menu and no longer stops the answer being
  written.
- Indexing a large file or downloading a model goes on to the end after the
  browser restarts the extension. It was cut off after two minutes.

## [0.16.0]

### Added

- Open the chat in a full browser tab, from the panel header or the toolbar
  icon's right-click menu. On wide screens the chat list stays open beside it.
  In a chat tab, "this page" is the last web page you used in that window, and
  its name is shown above the message box.
- The same chat can be open in the side panel and a tab. Both show the answer as
  it is written, and either can stop it. Only one of them answers at a time: a
  message sent from the other keeps its text in the box.
- Temporary chats, from the button next to New chat. They are not saved in this
  extension and end when you close the panel or open another chat. Your model
  server still receives your messages. "Keep this chat" saves one as a normal
  chat. Attachments, PDF export, reminders and saved artifacts are off in them,
  because they need stored data.
- Import chats from an Open WebUI export (JSON) or a ChatGPT data export (ZIP or
  JSON), under Settings → Privacy & data. Titles, dates, branches and model
  names are kept; images, files and tool calls leave a short note. Importing
  only adds chats, and the same file can be imported again without duplicates.
- Find on this page, from a new chat, the panel header or the page's right-click
  menu. Describe what you are looking for in
  your own words, and passages that mean the same are marked in the page, even
  when they use other words. The up and down arrow keys go through them. Every
  passage with the exact words is listed, in the order of the page. It works
  without a chat model, and the page is read on your device only. Finding by meaning works in English for now; in other
  languages it finds passages that share your words. PDFs are not covered.
- See what was read from a page. Each page above the message box opens the text
  that will be sent, and shows "Article only" or a percentage when part of the
  page was left out.
  You can switch between the whole page and its main text.
- Choose how many workers the built-in embedding model uses, from 2 to 4, in
  Settings. Each one uses more memory.
- LM Studio and llama.cpp have an API key field, for servers that require one.
- Ask where a link leads: models that can call tools can read a page with the
  address of every link. A link shown as a shortened address always comes with
  its full one.

- After ten answers, a new chat asks once if you want to write a store review.
  Either answer closes it for good.
- When an answer finishes and no chat is on screen, the toolbar icon shows how
  many are waiting. Opening the chat clears it.

### Changed

- With a model running in Ollama on this computer, the chat so far, and a short
  page added to it, are read while you type, so less is left to read when you
  send. What you are typing is not sent until you press send. The model works a
  little earlier for this, also when you type and then send nothing.
- Page and file text now goes before your question in the prompt, so editing or
  retrying a question lets a local model reuse what it already read.
- Long answers use about half the processor time while they are written.
- The store name is now "Ollama Client - Local AI Sidebar for Any Page". Inside
  the browser it is still Ollama Client.
- Setup is shorter. It asks where your AI should run: on this computer, or with
  an OpenAI, Anthropic or OpenRouter key, which is all you paste. A wrong key is
  caught before it is saved. When Ollama is not running yet, setup connects by
  itself once it starts.
- Reading aloud uses a voice that speaks the language of the answer, when your
  device has one.
- Reading a page takes less time when the page has finished loading and stays
  still: about 1 to 7 seconds instead of 9, depending on its length. Pages that
  are still changing get the same wait as before.
- Front pages, shops, lists and threads are read in full. Before, often only one
  part of such a page reached the model, and nothing said so. Articles are still
  read without the stories around them.
- Sources have a new look. An answer names each source right where it is used;
  point at a name to see the passage. One Sources button under the answer opens
  a list with the cited sources first, then the rest. Sites show the icon your
  browser already has; the extension never asks a site for one.
- The More panel is grouped: add files, pick open tabs, what this chat can use,
  and what applies to all chats. Chat instructions fold into one row.
- The "..." menus of a message and of a chat show a name for every action. Export
  opens the list of formats.
- Tabs you picked are shown by name above the message box, and can be removed
  there.
- The built-in embedding model indexes attached files with several workers: up to
  about four times faster with 16 GB of memory or more, and about twice as fast
  otherwise. Your questions go ahead of file indexing.
- When the browser cannot open a side panel, the chat opens in a tab instead of a
  small popup window.
- Text sent to the chat from a page or the address bar waits in memory instead of
  on disk (Firefox 115 or later).
- Answers from saved files and the open page find the right passage more often
  and send less text to the model. In our English tests the right passage was
  found for 90% of questions about saved files, up from 77%, and for 95% about
  a long page, up from 80%.
- Saved files work in Hindi, Chinese, Japanese and other languages the built-in
  model does not know.
- Follow-up questions keep using the files attached earlier in the chat. Before,
  a file counted only for the message it was attached to.
- Follow-up questions about a page read it again while its tab still shows it,
  and add only the passages that match. Before, the page counted only for the
  message it was sent with. Unticking the tab stops this for the chat, until you
  tick it or use the page again.
- A short page or file is sent whole instead of in pieces, without waiting for
  the embedding model.
- Pages reach the model with their headings, lists, code and tables. Before,
  they arrived as one run of text, so a table's values lost their columns. Pages
  are also split at their headings when they are searched.
- New files are split into shorter passages. Existing files keep working.
- "Relevance re-scoring" is now "Skip weak matches". It no longer reorders
  passages, which often pushed the right one out.

### Fixed

- A question sent right after opening a chat, or after "Keep this chat", waits for
  the chat's messages. It could start a second branch that hid the earlier
  messages, and the model answered without them.
- A question sent while a new chat is still opening goes to that chat. It stayed
  unsent in the chat you had left.
- When you close the panel during an answer, another panel or tab no longer
  starts a second answer in the same chat while the first is still being written.
- Stopping an answer while the chat is still searching no longer leaves "Turn
  failed before completion".
- With a chat open in both the side panel and a tab, stopping an answer in one
  could leave the other showing it as still running.
- Chrome: a model that needs more than about 30 seconds before its first word now
  answers. The browser ended the extension's background process while it waited,
  and the same question was sent again and again.
- Stop works even when the background process has ended. The question is not sent
  to the model again.
- "Switch & rebuild" keeps your uploaded files and indexes them again with the new
  embedding model. It used to delete their saved text without saying so.
- "Clear chat memory" stays cleared. The next time the panel opened, old chats were
  added back to memory.
- An answer that continues after a browser restart or an extension update is no
  longer cut off after two minutes and asked again on the next start.
- Opening the Models settings no longer erases a saved "Keep alive" value.
- The "Privacy strict" preset now does what it says: it turns off memory and stops
  embedding attached files. The two switches it used to set did nothing. It also
  no longer limits answers to the open page, which it cannot read: every question
  got "Insufficient page context". If you applied it before, this is corrected for
  you, unless you had switched memory on yourself. Attached files have their own
  switch in Settings.
- A question about an attached file that is not prepared for search is no longer
  sent to the embedding model.
- `olc -b opencode --plugin-dir <path>` removes only its own files from that
  directory when it stops. It used to delete the whole directory. It also refuses
  one that has files it would overwrite.
- `olc` recognizes a running Ollama when the terminal uses British English or most
  European languages. It stopped with "Could not verify the listener's process
  identity".
- Long messages in Hindi, Chinese, Japanese, Russian and other languages were
  refused as too long far too early. About twice as much text or more now fits.
- Reading aloud no longer stops when you scroll the message out of view. It
  stops when you open another chat.
- The read-aloud button no longer stays on "Loading voices…" on a device without
  voices.
- A page's opening paragraph is no longer lost when it is short and has a full
  date in it, such as "The ferry began running on 14 March 1987."
- Reading a page waits longer while the page is still loading more content. It
  could not see the page's requests before. A single slow request can still be
  missed.
- A page no longer keeps scrolling after its reading has hit the time limit. It
  goes back to where you were.
- With the selection toolbar off, selecting text no longer wakes the extension
  again and again.
- The selection toolbar and its result panel show the whole focus outline. Its top
  and bottom were cut off.
- Code blocks in answers have space above and below them.
- LM Studio: loaded models are listed, and Unload works.
- When LM Studio cannot load a model, the chat says so instead of blaming an
  image or another part of your message.
- The setup window no longer cuts off its buttons in a wide panel or tab.
- Editing a message and pressing Send failed with "The original sources are
  unavailable or have changed". The edited message now gets an answer and keeps
  its files and images.
- Selected text sent to the chat goes to one chat when both the side panel and a
  chat tab are open.
- Importing chats that carry no id no longer skips one that only looks like
  another.
- The chat follows a new question and its answer again. In a chat longer than the
  panel, both could land below what you see.
- A page source shows the tab's full title instead of part of it, such as only
  the site's name, and its passages start on a whole word. "Show passage"
  refused to open pages whose title had been cut.
- "Show passage" works on a page edited since the answer, as long as one longer
  line of the passage is still there. It gave up when the first one was gone.
- A page sent with a message is no longer scrolled and read a second time when the
  model asks for that tab.
- Firefox no longer writes model answers, web searches and connector results to
  its disk cache.
- Firefox: the toolbar button opens and closes the sidebar, and the keyboard
  shortcut works. On a Mac it is Ctrl+Shift+O.
- "Results to use" and the presets that set it now change how many passages an
  answer uses.
- A question about a long attached file is answered from the passages that match
  it. Models that can call tools got only the first pages.
- A question sent right after attaching a file waits until the file is indexed.
  It used to search only the part that was ready.
- While pages, files and memory are searched, the chat shows that step instead of
  "Loading model into memory".
- An unrelated question no longer fills the prompt with whole files.
- Memory no longer repeats messages from the chat you are already in.
- Reading a saved file no longer scans every stored passage.

## [0.15.5]

### Added

- A chat that no longer fits the model offers Compact conversation right on the
  failed message.
- Setup offers Chrome's built-in model where the browser has one.

### Changed

- Answers use far less CPU while they stream in, most of all on slower
  computers.
- A local model starts loading when you begin typing instead of when you send.
- Follow-up questions to a local model no longer reread the previous question
  and answer.
- Memory used for indexing past chats is released after 30 seconds instead of
  two minutes.
- When Ollama is already running, setup is one screen with a model picker. It
  prefers a model that is already loaded and passes over very small ones.
- The suggested first download is `gemma4:e2b`, which reads images and calls
  tools.
- The context button shows a number only when something is attached, and counts
  selected text and a page you asked to summarize.

### Fixed

- A model with a small context size answers without tools, and says so, instead
  of refusing even a first short message.
- Warnings raised while an answer is being prepared now reach the chat.
- Saved reasoning no longer counts against the context limit, so long chats with
  thinking models are not refused early.
- The context meter counts tools for models without built-in tool calling.
- Session metrics update during a chat instead of keeping their first value.
- The context panel no longer keeps one chat's compacted draft after you switch
  to another.

## [0.15.4]

### Added

- Available on Microsoft Edge Add-ons.

### Changed

- The Chrome and Edge package no longer carries Firefox-only settings.

### Fixed

- Chat explains that Edge Add-ons pages cannot be read instead of failing
  silently.
- Keyboard shortcut settings show the `edge://` address on Edge.
- A crafted Word file can no longer freeze file processing.

## [0.15.3]

### Added

- Chat shows estimated context use and a breakdown of attachments. Compact a
  conversation into an editable draft.
- Compare selected tabs, jump to cited passages and mark sites as local only
  so chat never sends their pages.
- Files & memory can search, preview, retry, reindex and remove saved documents.
- Appearance settings preview color themes, accents, density, corners, chat
  text size, message layout and syntax highlighting as you choose them.
- Workspaces group chats with their own instructions, model, knowledge set,
  saved pages, tools and an optional local-only mode.
- Video notes search YouTube, Udemy and Coursera captions, jump to
  timestamps, summarize by chapter or time range and export Markdown.

### Changed

- Models shows connection status in each provider row. Open a row to edit
  its connection, test it, or review unsaved changes.
- Privacy & data shows page access and counts of site rules and exclusions.
  Select a row to manage it in Pages & tabs.
- Chat gives messages and titles more room in narrow panels. The welcome
  screen offers to explain selected text when a passage is attached.
- Settings keep your search and current page when you resize the panel.
  Your theme choice survives a reload.
- Search results take you straight to the matching control. You can undo a
  recent change from Overview.
- Site rules stay visible when disabled. Removing a rule asks for confirmation.
- Local-only site rules also apply when a narrower rule matches. Patterns
  accept a scheme, a port and `*.example.com` for the bare domain.
- A damaged workspace, site rule or appearance setting no longer resets or
  blocks the rest. Moving a chat out of a local-only workspace asks first.
- Video notes keep partial summaries, survive closing the sheet and explain
  when the tab changed video or an ad is playing.
- Files & memory show why indexing failed, mark outdated indexes and keep a
  failed retry listed. Search says when it stopped early in a large library.
  Deleting a knowledge set removes its embeddings.
- Restores validate settings before replacing chats, and Erase all data also
  clears saved file names.
- Sources show an opened passage at full width. The match strength, page and
  context-limit note sit under the title instead of cutting it off.
- Overview uses the same names as the sidebar and lists remote destinations
  as tags. Recent changes format numbers for your language.

### Fixed

- Uploaded HTML files no longer index their stylesheets, scripts or page
  title. Remove and upload HTML files added earlier again to drop that text
  from search.

### Removed

- Removed the experimental Chrome browser agent and its debugger permission.
  You can still summarize pages, read PDFs, and ask about selected text.
  Saved agent results remain in chat history.

## [0.15.2]

### Added

- Use “Summarize this page” to bring the current page into chat.

### Changed

- Settings now group status checks, controls, and recent changes.

## [0.15.1]

### Added

- Attach and dictate from the composer: a paperclip and a mic sit next to
  Send, and staged files and images show as chips with their status.
- A new-chat button in the side panel header.
- Edit a sent message and send it again; the old answer stays as an earlier
  version. Deleting a message can be undone for a few seconds.
- Turn the selection toolbar off for one site or everywhere from the toolbar
  itself. Translate uses your language instead of always English.
- Setup links to the Ollama download when Ollama is not running, says when
  the server has no chat model yet, and can be resumed from the Help tab.

- Copy one source excerpt with its document title and page or its web address.
- In chat history, use the arrow keys to choose a result and Enter to open it.
- Unsent text stays with its chat while the panel is open.

- Per-chat connectors: switch an MCP connector off for one chat from the
  Context sheet, and the choice stays with that chat.
- Answers from a PDF cite the page they came from, and PDF tabs can be read
  as context. A scanned, locked, damaged or oversized PDF says why it was
  not read.
- Type `/` at the start of a line to insert a prompt template. Cmd+/ opens
  the prompt library, like Ctrl+/.
- Search chat history by the words in its messages from the history drawer;
  a hit opens scrolled to that message. Chats can be renamed and exported as
  Markdown.
- Add selected page text to the next message as a removable quote, from the
  selection toolbar or the context menu.
- Ollama thinking models can turn thinking off.
- Keenable as an opt-in web search provider (API key required).
- Page, file search and web search switches are per chat: turning one off in
  a chat leaves your other chats alone, and new chats start from your
  settings.
- The composer shows where a message goes: this computer or the server's
  host name.

### Changed

- Basic settings now show web search, file search, the selection toolbar
  switch, connectors and memory; tuning and embedding internals moved to
  Power and Advanced.
- Excluded sites take a plain domain or `*.example.com`; existing regular
  expressions keep working.
- The reset page lists nine named groups. Deleting all chats is its own action
  and asks you to type DELETE.
- Session token metrics are off by default and the character count is gone.
- The composer's "Context" button is now "More". The model picker lists chat
  models only, with one line of detail per model; the search model is chosen
  in settings.
- The selection toolbar is off for new installs and can be turned on from the
  side panel's start screen. Existing installs keep their setting.
- Built-in prompt templates appear in your language until you edit them.
- Adding a connector starts with a server URL or the popular list; other ways
  sit under one toggle, and a half-filled form survives a tab switch.
  Connector and model settings warn before you leave unsaved changes.
- Settings use plain words for file search tuning ("Pieces per file",
  "Results to use"); the technical terms still find them in search.
- Onboarding, web search and diagnostics are translated in every language.

### Fixed

- Staged files and images stay with the chat they were added to instead of
  following you into another chat.
- A file that failed to upload stays visible with Retry and Remove, and
  blocks Send until you deal with it.
- A file can be sent as soon as its text is extracted; indexing for search
  finishes in the background and a failure no longer drops the file.
- Number fields in settings accept what you type and check it on blur instead
  of jumping to the minimum on every keystroke.
- Selection actions send the page's address without its query string.
- The built-in “Research Outline” prompt no longer contains stray text;
  saved copies are repaired.
- Keyboard shortcuts require a modifier key.
- The Help tab no longer loads an image from a third-party site.
- The tab picker shows how many selected tabs finished reading, including
  selections hidden by the current search.
- “Ask about a file” opens the file picker and keeps the question already typed.
- Settings writes and backup restores check browser sync storage limits for the
  whole batch. Oversized site rules, provider lists, model routing maps and global
  knowledge prompts stay on this device and travel in backups. Smaller edits sync again.
- Upgrading reads legacy model presets directly into SQLite and preserves prompts
  from both legacy template libraries, including conflicting versions.

- A file still processing shows in the composer, and Enter and Send wait for
  it. Attachments are cleared only once the message is saved, so a failed
  send (no model selected, for example) keeps them.
- The local bridge config no longer shows tokens on screen until you reveal
  it; Copy and Download still work.
- Refresh in the tab list re-reads the selected tabs, so a tab that failed to
  read can be retried after reloading it.
- Semantic chat search scrolls to the message it found, every time it is
  opened.
- "Open settings" on a provider error opens the provider that failed and its
  connection test, not the default provider.
- New chat, or picking a chat, closes the history drawer and puts the caret
  in the composer.
- The OpenRouter connection test checks the API key, and a missing key is
  named as missing rather than rejected.
- First-run setup checks a local-network or hosted provider only when asked,
  and says where the check goes.
- Safe search is no longer offered for Tavily, which never sent it.
- CI browser jobs run on Ubuntu 24.04; Playwright 1.60 has no Chromium build
  for Ubuntu 26.04.

## [0.15.0]

### Added

- Opt-in Ollama cloud discovery now includes the public cloud catalog, including
  models missing from the daemon's recommendations. Availability and usage
  limits remain controlled by the user's Ollama account.
- Ollama web search is available as a configured search provider for local and
  cloud models that support tools, using an Ollama API key.

### Changed

- Agent outcomes are graded: verified, supported by the completion reviewer,
  or claimed. A run with any claimed outcome settles as **Reported, not
  checked** instead of done. Rejected submissions, toasts standing in for a
  save, and quotes from the wrong row no longer count as completion.
- Every reset asks first; deleting chat history no longer runs on one click.
- The selection toolbar works from the keyboard, returns focus, and stops the
  model when closed. Reduced motion is honoured across the panel, settings and
  toolbar, and settings search works with the arrow keys.
- Connection failures name the cause (not running, blocked origin, sign-in,
  not found, timeout, payment) and show the `OLLAMA_ORIGINS` command to copy.
  Chat failures are one sentence with one action, without a duplicate toast.
- English copy rewritten in plain user language across the extension.
- Linting and formatting moved from Biome to Oxlint and Oxfmt.
- Settings: "Model behavior" is now **Providers & models**, and settings opens
  there when no provider works. Rarely needed preferences sit under
  **Advanced**; Beta badges stay only on the agent and beta providers.
- A reply with no text says so, with Retry, instead of showing an empty
  bubble. Empty replies are no longer sent back to the model as history.
- Each selection action has its own icon, and the selection toolbar's colors
  come from the same theme as the app.
- Bug reports ask for the provider version and server log lines.
- The agent presses plain links and checkboxes with real input where it can,
  so single-page apps and framework-controlled checkboxes respond. It can
  also open disclosures, use labels that stand in for hidden toggles, close
  overlays with Escape, set date, time, range and colour inputs, and add to
  multiple selects.
- The agent reopens a record itself to confirm a save, computes "cheapest"
  and "highest" answers from the values it collected, and refuses a step on
  another record's row.
- Longer tasks get a larger step and time budget, up to a fixed ceiling, and
  the run card shows how many parts are done. Loop and refusal limits now
  survive a background worker restart.
- The completion reviewer can mark a checked outcome as only claimed when the
  evidence contradicts it, and text the agent types with real input is
  committed when it leaves the field.
- Long agent tasks keep track of every page they have visited and use facts
  they already read instead of going back for them. Loops over several pages
  and repeated waits on a page that is not changing are caught sooner.
- "Don't change anything" is honoured on a run that only read, without asking
  the user. A step on a control that is no longer on the page is refused and
  explained instead of ending the run.
- Comparisons and checks of boxes, switches and accepted terms understand
  German, Spanish, French, Italian, Russian and Hindi; comparisons also
  understand Japanese and Chinese.
- Pressing "Continue to payment" again asks first, and "Add to cart" and
  "Approve" are held to the same limits as placing an order, so "don't
  approve anything" stops the agent before it approves.
- A full knowledge store now refuses new indexing and says so, in uploads and
  in a side-panel notice that links to the limit setting, instead of silently
  deleting the oldest vectors. The storage limit defaults to 0 (no limit); a
  limit you already set is kept.
- Opening a chat reads image metadata only and loads each image as it comes
  near the screen, so chats with many images open faster and use less memory.

### Security

- The network rule that lets the extension reach local Ollama applied to
  requests from any website, so a page could use a local Ollama through it.
  Origin handling now applies only to the extension's own requests, on
  Chromium and Firefox, and the old rule is removed on update.
- A link the agent presses with real input counts only when it lands on its
  own address, in the same tab or a new one, and ticking a box can no longer
  set off a form submission.

### Fixed

- Short answers could disappear after they finished: a delayed save from the
  panel overwrote the saved reply with empty text (#171).
- Text in Ollama's final stream chunk is no longer dropped when tools are on,
  and a reply ending in a partial tag keeps its last characters.
- Model listing now gets the same Origin handling as chat, so Ollama behind a
  proxy no longer answers listing with 403 (#464). Firefox gets the same fix
  through `webRequest`.
- Warming a model uses the same context settings as chat, so the first message
  no longer reloads it.
- Models that write both text and images, such as an LM Studio model with image
  output turned on, chat normally instead of failing every turn with "invalid
  image generation response" (#454).
- SearXNG explains when it refuses JSON results (#437).
- Production dependency audit findings (DOMPurify, markdown-it, PostCSS,
  Mermaid, KaTeX and others).

## [0.14.0]

### Added

- **Browser agent preview (Chromium, experimental, off by default).** The chat
  model hands a task to a supervised agent with `browser_task`; the run's card
  appears above that turn's answer and follow-ups are ordinary messages. There
  is no mode to switch into. Submissions, destructive actions, payments,
  sign-ins and sensitive fields always ask first. Firefox keeps the DOM backend
  and says so.
- The agent reads child frames on allowed sites, open shadow roots and large
  pages within its context budget, can take a screenshot when it needs one,
  and works in a background tab without bringing it to the front.
- A settled run can be continued, retried or started over from its card. A
  retry never repeats an effect the parent run already completed, and is
  refused if that record cannot be read in full.
- A paused run can be set to **continue with the panel closed**. Consent is
  per run and names the model and scope; supervised runs still pause on close.
- Built-in offline embeddings: new installs index files, pages and chat memory
  with a bundled MiniLM model, no embedding server needed. Existing users keep
  their setup until they choose **Migrate to built-in embeddings**.
- `olc` manages local Docker servers (Laya, SearXNG), and `olc list` shows
  every backend it started. Codex and OpenCode token usage, web sources and
  context length are passed through to the extension.

### Changed

- Agent completion is checked, not trusted: a task is reported done only when
  page evidence supports each requirement, undecided claims go to an
  independent review, and the final report lists verified, partial and unmet
  items separately.
- The agent retries temporary provider failures (429/503) a bounded number of
  times and recovers from stalls within a fixed budget before asking you.
  Authentication and configuration errors stop immediately.
- Runtime context now rides on the latest user message, so the system prompt
  stays byte-stable for provider prompt caching.

### Fixed

- YouTube transcripts are read from the consolidated transcript panel.
- `olc -b fm` no longer hangs at startup when `fm serve` accepts the socket but
  never answers its health check.
- A partial agent result keeps the answers of items it verified.
- Answer sources are kept when a provider reports the same citations in both
  the streamed delta and the final message.
- Two `olc -b laya` commands run at once no longer undo each other's upgrade;
  the second stops and names the command still in progress.

### Development

- Frozen benchmark and held-out qualification suites, plus a release
  assessment that gates agent rollout on two-model live evidence.
- Run-owned artifact handles lay the groundwork for agent file workflows; no
  file actions are exposed to the model yet.

## [0.13.4]

### Fixed

- OpenCode Zen free-tier refusals are answered with `403` and an actionable
  message instead of a generic `502`. The gateway rejects free-tier requests
  carrying per-tool disable flags, which this proxy always sends to keep the
  runtime's native tools off; the refusal now names the model and the working
  paths (a key-backed provider model, or OpenCode's own TUI/Desktop) so the
  extension no longer reports the proxy as down.

## [0.13.3]

### Added

- `olc -b fm` (alias `-b apple`) serves Apple's on-device Foundation Model on
  macOS 27 at `127.0.0.1:8085`, so it can be added as an OpenAI-compatible
  provider. `fm serve` refuses browser requests on its own; olc runs it on a
  private socket and applies its own origin policy. The model is listed as
  `apple/foundation` with its 8K context, image input and no tool calling.

- Web search can route through the selected agent runtime's native search tool.
  Ollama Client still exposes one provider-neutral `web_search` tool and keeps
  configured SearXNG, Brave, and Tavily backends available as explicit choices.
- `olc` adds native Ollama lifecycle management with `--lan`, `--local`,
  `--check`, and `--json`, safe app/service ownership checks, process-scoped
  child environments, and strict option validation.

### Changed

- The browser agent ships as **experimental** and opt-in, with its own settings
  tab and a switch in the chat's Context sheet. Until it is turned on, the chat
  model is neither offered `browser_task` nor able to call it. Every profile, new or upgraded, sees a
  one-time notice introducing it, which recommends capable hosted models.
  Asking for a browser task while it is off shows a card instead of a reply:
  **Turn on and continue** enables it and runs the same request, **Continue
  without** sends it as it was, and the model is told browser actions are off
  rather than calling them denied.
- On Chromium, `tabGroups` is now a required permission alongside `debugger`
  and `webNavigation`, so the update from 0.13.x asks for consent once and
  tab-group reading and the agent's own tab group work without a further
  prompt. It stays optional on Firefox, and its switch leaves Chromium's
  Privacy panel because a required permission cannot be revoked there.
- Ollama's hosted `:cloud` recommendations are off by default, with a switch at
  the top of Ollama's list in the model menu. They need a signed-in daemon and
  often a paid plan, and without one a chosen model failed at send time.
  `:cloud` models pulled with `ollama pull` are listed either way.
- Custom providers on NVIDIA, Vercel AI Gateway, Cloudflare AI Gateway,
  Fireworks, DeepInfra, Hugging Face and Cerebras show their vendor's mark.
  Other remote providers look for a favicon on the vendor's own site — its
  registrable domain, then `www.` — instead of only one level above the API
  host, still without following redirects.
- The session stats sit in the middle of the chat header; the thinking panel
  and the model menu's provider rail now share the radius of the surfaces
  around them. Settings dropdowns show their option's label rather than its
  stored value.
- All olc backends now detach by default. `--debug` implies foreground; explicit
  `--foreground`/`--detached` control the session. Detached proxies report readiness,
  PID, private logs, and shutdown instructions.
- `olc` now defaults to native Ollama on port 11434. Use `olc -b codex`
  for the Codex proxy on port 8083 or `olc -b opencode` for the OpenCode proxy
  on port 8084; `-b` aliases `--backend`.
- Embedding requests use stricter cache identities, propagate cancellation
  through provider and storage boundaries, retry rate limits without discarding
  successful batches, and retain keyword context when dense embedding fails.
- Embedding batches and search-cache retention are tuned against reproducible
  performance benchmarks while preserving the extension bundle budgets.
- olc never persists app, service, user, or machine environment; an incompatible
  macOS app transitions to a standalone process safely.

### Fixed

- The macOS Ollama app now gets a full minute to finish quitting before olc
  gives up, and an exit during the final poll is treated as an exit rather than
  a timeout. Previously a slower-than-ten-second quit aborted the transition
  after the app had already been signalled, leaving no server running and no
  replacement started.

### Removed

- The model-callable `selected_text` reader is removed. Pending page selections
  remain an explicit, consumable composer handoff instead of silently becoming
  live tool state, so stale selections cannot be read during a later turn.

### Development

- Release metadata checks now reject a missing current-version changelog entry
  while workspace package versions continue to use the existing dynamic
  package-discovery contract.
- Packaged Chromium provider regression coverage now blocks on fragmented or
  malformed SSE handling plus HTTP and connection-failure propagation through
  durable turns, while custom provider base URLs remain fully configurable.
- Biome now enforces an initial cognitive-complexity ceiling so newly changed
  code cannot grow unchecked while the threshold is tightened incrementally.
- Verification scripts are organized by purpose and the release gate now builds
  each browser target once before reusing those artifacts for smoke, bundle,
  migration, recovery, and critical browser checks.
- Documentation articles remain centered on wide screens, terminal snippets use
  recognizable red/yellow/green window controls, and the README no longer
  advertises the removed selected-text tool.
- Every release now publishes the `olc.sh` and `olc.ps1` install wrappers with a
  `sha256` for each, alongside the archives they install. The READMEs lead with
  pinning a wrapper to a tag and verifying it before it runs; the one-line
  installer is documented below it as the unverified quick path, and every guide
  that shows it links to the verified one.
- Embedding generation from extension pages now crosses the validated,
  background-owned `embeddings.generate` RPC. The RPC preserves model/provider
  identity, forwards cancellation, and bounds stalled provider work with a
  generous 15-minute deadline. Background RAG and UI maintenance use application
  service seams instead of importing persistence adapters across ownership
  boundaries.

## [0.13.2]

### Added

- The `olc` local proxy now supports both OpenCode and Codex agent backends,
  including native tool-call round trips, provider-neutral generated images,
  installer scripts, and documented local run commands.
- Per-model reasoning effort can be configured and is translated to the native
  request shape supported by each provider.

### Fixed

- File RAG keyword search now indexes filenames, so questions referencing
  hyphenated filenames such as `ChatGPT-Memory.txt` retrieve their contents.

- RAG query reformulation now reuses the selected model's context, thread, GPU,
  batch, and keep-alive settings. Ollama no longer restarts the runner between a
  rewrite request using its default 4K context and a chat request using the
  configured context window.
- Embedding responses are validated before retrieval, cancellation reaches
  in-flight context and embedding work, and transient fallback vectors are not
  cached as if the primary route produced them.
- Query-rewrite history is bounded, expected rewrite timeouts fall back to the
  original query without a warning stack, and a real user cancellation remains
  distinct from that best-effort timeout.
- Imported or clock-skewed session trees recover to a structural leaf instead
  of attaching the next message to an internal timestamp-selected node.
- Generated-image requests through the Codex backend are routed to the image
  operation rather than falling through to text generation.

### Development

- Provider wire contracts now cover the built-in local providers plus major
  frontier, router, Anthropic, and Chinese frontier APIs while retaining fully
  configurable provider base URLs.
- Unit coverage runs in parallel shards with enforced thresholds. Packaged
  Chromium and Firefox regression gates exercise the extension-to-provider
  path, custom local-provider URLs, streaming text, malformed or partial SSE,
  HTTP and connection failures, and the Ollama model-reload regression.

## [0.13.1]

### Added

- Ollama cloud models are now discoverable. Local `/api/tags` discovery stays
  authoritative and hosted recommendations are appended only after a successful
  supplemental lookup, so malformed cloud metadata cannot invalidate the local
  catalog.

### Fixed

- The store listing name and description are restored. Both are generated from
  `src/locales/*/translation.json`, and the 0.12.7 store metadata was lost when
  0.13.0 reconciled its release ancestry — 0.13.0 shipped the pre-0.12.7 title
  in all nine locales.
- OpenAI-compatible model discovery now accepts both standard `{ data: [] }`
  catalogs and documented bare-array variants, normalizes common hosted
  context/capability fields, and keeps valid models when unrelated entries or
  optional metadata are malformed. A provider reporting an unknown context size
  is no longer rejected.
- Turns blocked by a disabled optional permission now surface the missing
  permission and resume after it is granted, instead of leaving the model to
  infer a capability it was never offered.
- Content hashing for embeddings sampled only the first 1000 characters of long
  text, so chunks sharing an opening collided and the cache returned another
  chunk's vector.
- A session whose stored leaf is absent from the message tree now falls back to
  the newest node instead of rendering an empty conversation over intact rows.
  An undecodable message tree raises rather than persisting a guessed parent.
- Loaded-model listing ignores stale responses, and an unload during an
  in-flight refresh no longer leaves the panel on a permanent spinner.

### Changed

- The BM25 keyword index no longer retains full embedding vectors, which
  duplicated what Dexie and the ANN backend already hold; hybrid search reads
  surviving candidates back by id before fusion.
- Markdown is parsed on a throttle during streaming instead of re-parsing the
  whole message per token, the parser is shared across bubbles, and session load
  reads a narrow projection rather than every message row.
- Page extraction runs on one refcounted sweep that pauses while the document is
  hidden, replacing one timer per mounted consumer and the concurrent
  extractions that came with it. The tab content cache is now bounded.
- Embedding configuration is memoized until `storage.onChanged` fires rather
  than re-read per chunk and per vector operation.

## [0.13.0]

### Added

- Ingestion and model-pull jobs now recover from MV3 background-worker
  suspension. Progress is checkpointed durably, interrupted work is reconciled
  on startup, and the UI can reconnect to the same job instead of silently
  losing it.
- Durable turns now resume through one background-owned lifecycle covering
  context building, generation, cancellation, completion, and failure. The UI
  reconnects to persisted snapshots after a worker restart rather than becoming
  a second writer of assistant state.

### Changed

- Native and prompt-based tool loops now share one checkpointed orchestration
  path for model calls, ordered tool batches, approvals, replay, and recovery.
  Approval boundaries are flushed before waiting, so a suspended worker can
  continue without repeating an already recorded effect.
- Chat history now ships with one SQLite implementation. The legacy database
  fallback runs on official sqlite-wasm instead of bundling sql.js as a second
  engine, while preserving the original migration source and read-only export
  recovery for damaged databases.
- Streaming events and durable tool-loop checkpoints are versioned and runtime
  validated before use. Invalid persisted state fails safely instead of being
  replayed as trusted data.
- Activity and retrieved-context labels persist translation keys with safe
  fallback text, so restored history follows the selected language instead of
  freezing generated labels in the language active when they were created.

### Fixed

- Requests that need disabled optional browser access now show a durable,
  localized recovery card in the conversation before model generation.
  Bookmarks, history, downloads, tab groups, browser sessions, and reminders
  can be enabled from the card and resume the original request automatically,
  or deep-link to their highlighted Privacy & permissions control. General
  discussion of topics such as world history does not trigger the prompt.
- Overlapping file submissions no longer replace each other's processing rows
  with stale UI state.
- Durable assistant messages can no longer be overwritten by a delayed UI
  persistence timer after the background has recorded a newer snapshot or
  terminal state. The separately characterized legacy stream path keeps its
  existing compatibility behavior.
- Malformed provider configuration, secret journals, and reset journals are
  rejected or recovered field-by-field without applying partial cleanup,
  exposing stored credentials, or discarding forward-compatible fields.

### Development

- Added environment-independent `@ollama-client/contracts`,
  `@ollama-client/runtime-core`, and `@ollama-client/chat-runtime` workspace
  packages. They own shared schemas, deterministic runtime primitives, and
  port-driven turn/context/tool-loop orchestration while browser, provider,
  persistence, and React adapters remain in the extension.
- Added architecture contracts for package dependencies, the single SQLite
  owner, repository access, background import direction, test placement, and
  JSDoc documentation comments.
- Release verification now covers independent package typechecks, 2,629 unit
  and integration tests, Chrome MV3 and Firefox MV2 packages, bundle budgets,
  generated resources, and packaged migration/restart fixtures.
- Dependency installation uses pnpm 11 with a seven-day minimum release age for
  newly selected packages.

## [0.12.8]

### Fixed

- Models you type in yourself now reach the model menu even when the provider
  has no model list to discover. A custom provider whose `/models` request
  failed had its manually added model IDs dropped along with the request, so the
  provider was absent from the menu entirely and nothing could be selected from
  it. The IDs are configuration, not discovery, and are now kept either way.
- Testing a provider that only implements chat — many hosted OpenAI-compatible
  routers do — no longer reports "Connection Failed". A server that answers the
  model-list request with "no such endpoint" is checked against the chat
  endpoint instead, using one of the model IDs you added and one token, and
  reported as working when a token comes back. A refused key, a rate limit, and
  a server error still fail as before. So do the two ways an address can answer
  without being a chat endpoint: one that takes the request and goes quiet is
  reported after twenty seconds, and one that replies without generating
  anything — what a proxy or a login page does — is reported as an address to
  check rather than counted as a reply.
- A mistyped base URL is now told apart from a provider that simply publishes
  no model list — both answer the same way — and reported as a base URL to
  check rather than as a working provider.
- A provider that returns HTTP 404 no longer reports "The provider
  configuration was not found", which described a different problem than the
  one you had. The provider's own message — which model or endpoint was missing,
  and what to check — is shown instead.
- The model menu now names providers that returned nothing, instead of leaving
  them silently absent from the list.
- Switching the theme in Firefox no longer leaves the extension sluggish. The
  saved preference was written back every time it arrived, and Firefox reports
  a write as a change whether or not anything moved, so one switch kept
  arriving and being rewritten for as long as the page stayed open. The
  preference is now applied only when it differs.

### Changed

- A provider with no model list is asked for one once, not on every refresh. A
  chat-only endpoint used to collect a failed request every few seconds — from
  the model menu and from the background connection check — for an answer that
  was never going to change. The answer is now remembered per provider on this
  device, and re-checked after a day, whenever the base URL, wire, or preset
  changes, and whenever you press Test.
- The background connection check runs once a minute instead of every ten
  seconds, and pauses while the settings page is in a hidden tab. Editing a
  provider still re-checks it immediately.
- A provider running on model IDs you declared is labelled as such rather than
  reported as a failed connection.
- Editing a provider's base URL no longer runs a connection test on every
  keystroke. Typing one URL fired one test per character — on a hosted
  provider, a real API call per keypress — and none of them told you anything,
  because the check reads saved configuration and you were still typing. The
  check now runs when a change is saved, and the status you see after saving
  describes the endpoint you just saved rather than the one before it.
- A support report no longer says "Provider reachable: no" for a provider that
  publishes no model list, and no longer says "yes" on the strength of a model
  list that the IDs you declared filled in on their own. It reports what was
  actually confirmed, and "not checked" when nothing was — a mistyped base URL
  and a working chat-only provider answer alike from there, and either guess
  sends whoever reads the report after the wrong thing.
- A provider that publishes no model list is marked "model IDs only" in both
  the provider grid and the panel header. Each read the model count on its own
  and showed a green connected dot for an endpoint the background check never
  contacted; the count comes from the IDs you declared. Testing the connection
  still reaches the endpoint and still reports what it found.

## [0.12.7]

### Changed

- The store listing now names the three verified providers in its title, so
  searching for LM Studio or llama.cpp can find the extension at all. The
  summary drops "Chrome extension" — which the store already knew, and which
  was wrong on Firefox, where the same text appears in the add-ons manager in
  every language — and names local RAG, web search, and page context instead.
- The README links the Firefox add-on. It has been published since 0.12.6 but
  the repository only offered a Chrome Web Store link.

No functional changes: this release is store metadata only.

## [0.12.6]

### Added

- The context sheet's tab list reports how many of the listed tabs are going
  into the prompt, and gains a select-all control scoped to whatever the search
  filter is showing — so a filtered selection never silently includes tabs you
  cannot see. Once every listed tab is selected, the same control clears them.

### Changed

- Model parameter sizes now come from whatever each server actually reports, and
  are shown on one scale. LM Studio models read their size from the model id,
  since no LM Studio endpoint reports a size of any kind; OpenAI-compatible
  servers (vLLM, LocalAI, KoboldCPP, llama-swap) do the same, so a self-hosted
  `Qwen3-8B` no longer shows a blank badge next to sizes from Ollama and
  llama.cpp. Ids that do not state a size unambiguously stay blank rather than
  having one guessed for them.
- Ollama models stored as safetensors or MLX now show their family, size, and
  quantization instead of blank fields. `/api/tags` omits those for non-GGUF
  models, so they are filled in from `/api/show` for exactly the models missing
  them, with the result cached per model file.
- LM Studio models that report tool support in their catalog entry now have tool
  calling detected from that report rather than inferred from a provider
  default.
- The capability sheet now describes what your provider reported for *this*
  model — everything, some of it, or nothing — instead of a fixed claim about
  the provider. **Detect** runs its checks one at a time, so a local server
  loading a model no longer spends the other checks' timeouts waiting behind it,
  and a check that could not finish is now named as unfinished instead of shown
  as an unsupported capability.
- Context sheet rows carry one stable label each ("Page & tab context", "Search
  uploaded files", "Web search"); the checkmark alone shows whether a row is on.
  Labels no longer change wording when you enable them.
- The context summary moved under the sheet's title, where it stays visible in
  every view, and screenshot capture joined the upload row — both stage an
  attachment for the next message. Permissions & privacy and Attachments now
  show a chevron, which is the sheet's only navigation affordance.
- Dense side-panel rows across the model menu and context sheet share one
  spacing scale. Leading edges had drifted to 8/16/18/26 pixels within a single
  sheet, the model menu reserved about 33 pixels of unusable space on the right
  of every row, and the tab list was capped at a height that clipped a row
  mid-way while leaving the rest of the sheet empty.
- Model icons are matched on name tokens. "dolphin-llama3" is no longer given
  the Phi icon because its name contains "phi", "codellama" reaches the code
  icon, and embedding models are recognized as embedding models before their
  family is considered. Added icons for starcoder, mixtral, qwen, and deepseek.
- Bumped package version to `0.12.6`.

### Fixed

- A reply that finishes without any answer now says so and offers a retry.
  Providers report a model unloaded mid-turn — or a conversation with no room
  left to answer in — as a successful, empty response, which used to leave a
  blank assistant bubble with nothing to read and no way to retry.
- Every message on the send path is now translated: the "no model selected" and
  provider-selection warnings, the failures for creating a chat and saving a
  message, the context-preparation failure, the grounded-only refusal, the
  context-trimmed notice, and the retrieval warning. All of these previously
  appeared in English regardless of the selected language.
- YouTube transcripts now come from the video you are watching. YouTube changes
  videos without reloading the page, so the transcript could be read from
  whichever video the tab opened on, with nothing to indicate the mismatch.
  Captions also prefer your browser's language when the video offers them, with
  English as the fallback; timestamps are still included on every line.
- A cancelled model-list request now reports the cancellation instead of
  returning a partial catalog assembled from whatever finished first.
- The capability sheet no longer credits a provider's catalog for a capability
  that was actually taken from the provider default.
- Reasoning support is no longer reported as definitively absent for LM Studio
  models. Their catalog does not describe reasoning at all, so a reasoning model
  could be marked as not supporting it; it is now left for a probe or your
  override to settle.
- Repeated model lists no longer re-request the same model details on every
  refresh.
- Staged images in the attachments view now fill the sheet's width instead of
  sitting as small fixed tiles in an otherwise empty panel.
- Restoring a backup made by version 0.6.3 or earlier now says that its chats are
  in a format the extension no longer reads, instead of reporting the archive as
  missing a database file. Its settings, embeddings, and knowledge sets still
  restore.

### Development

- Chat-database worker failures now report their cause — message and source
  location, including for a worker that fails to load — rather than "worker
  crashed", and a message the worker cannot clone no longer leaves its caller
  waiting forever. That reporting immediately identified a development-only
  failure where the dev server's origin was missing from `worker-src`, so
  durable chat history could never migrate to OPFS under `pnpm dev`. Packaged
  builds are byte-identical, and a test asserts a dev origin cannot reach a
  packaged manifest.
- The selection overlay reads its state from a context instead of forwarding 32
  props through five components, so adding a control is one edit rather than
  four.
- The chat context sheet is split by job: settings, tab-list reconciliation,
  summary composition, and views each own a module, leaving the sheet itself at
  about 205 lines.
- Icons are imported from `lucide-react` directly; the re-export barrel bought
  no bundle savings and enforced nothing, and it split the convention across 116
  files.
- Removed components with no caller outside their own layer, and fixed component
  name suffixes to describe what each one renders.
- Split the settings search/deep-link registry into one module per options tab
  while preserving its existing public API and ordering.
- Added a policy registry for retained runtime messages and ports, plus source
  contracts that keep chat history behind its repository facade, SQLite
  internals out of feature/UI code, and feature stores out of the root store
  directory.
- Extracted the tab-context picker from the chat context menu so tab browsing
  and preview behavior can evolve independently from attachment and model
  context controls.
- Stopped generating the obsolete all-languages TypeScript catalog. App
  translations remain source JSON files loaded as one lazy chunk per language;
  generation now produces only extension metadata and the small selection
  overlay catalogs.
- Resource generation no longer runs on `pnpm install`. Every build script
  already runs it, the committed extension locales do not depend on it, and CI
  keeps its own generated-drift and translation gates.
- Aligned local verification with CI's dead-code and translation-completeness
  gates, and extended browser smoke checks to enforce lazy locale packaging for
  both browser targets.

### Documentation

- `AGENTS.md` is organized around rules rather than history, and now documents
  capability detection, the per-server differences in what a model list reports,
  and the development-build facts that were previously only learned by
  rediscovering them.

## [0.12.5] - 2026-07-29

### Added

- Chrome and Firefox package budgets now cover unpacked size, ZIP size, the
  largest generated chunk, duplicate binary assets, and critical entry
  surfaces. Dead-code checks also run in CI.
- Two new diagnostic self-tests. **Local provider CORS rule** reports whether
  Chromium's request-header rule is installed and still matches the provider
  address you have configured — a rule left behind by an older address looks
  identical to an unreachable server otherwise, and those two are the most
  commonly reported failures. Firefox reports it as not applicable, since it
  asks you to configure the origin on the server instead.
- **Turn recovery checkpoints** self-test, which checks that an interrupted
  reply can still be recovered and that a turn waiting at a tool-approval
  prompt is not mistaken for an abandoned one.

### Changed

- Ordinary pages now load only a small selection detector. The React selection
  overlay, its active-locale catalog, page extraction, provider-model
  discovery, inactive settings tabs, and backup code load only when needed.
- Extension icons now use purpose-sized 16–128 pixel assets instead of shipping
  one oversized source image.
- Removed Mermaid runtime rendering and unused font subsets. Mermaid source can
  still be previewed as text, copied, and downloaded.
- Standardized typechecking on one TypeScript package.
- Release and documentation scripts now use the installed `tsx` executable
  instead of allowing `npx` to resolve or download a different version.
- Prompt templates are stored as individual database rows instead of one
  synced blob. Editing a template no longer rewrites the whole library, and a
  large collection can no longer fail to save because the sync-storage limit
  was reached. Existing templates move across on first use, import and export
  are unchanged, and anything that fails to convert is left in place rather
  than discarded.
- Settings now report an over-limit save with the setting that caused it,
  instead of the browser silently rejecting the write.
- Loaded-model details for LM Studio now show model family, size, and
  quantization instead of blank fields.
- Model information, loaded models, unload, warm-up, model-library search, and
  embedding-model checks all moved onto the internal typed request boundary
  introduced in 0.12.4, which validates both ends and keeps credentials and
  endpoints out of results.
- Bumped package version to `0.12.5`.

### Fixed

- Selection-overlay injection can recover from transient background injection,
  locale loading, and mount failures. The bootstrap waits for an explicit
  ready signal and releases its retry latch when startup does not complete.
- A duplicated provider entry is now collapsed to one, keeping whichever copy
  holds your API key or custom models. Previously both entries could persist,
  with the second invisible to everything that looked a provider up by name
  while still appearing in the provider list.
- Removed three provider actions that no code path could reach.

### Security

- Page, web-search, browser-history, selection, screenshot, and local-document
  tool results are marked as untrusted input. When one enters a turn, approval
  grants issued against earlier input no longer authorize later tool calls,
  and a tainted turn cannot create a persisted **Always allow** grant.

### Development

- CI now rejects generated-resource drift and incomplete translations
  explicitly, in addition to type, lint, dead-code, test, package, and bundle
  checks.
- Critical packaged-browser persistence tests cover Chromium owner restart,
  migration, rollback-blob integrity, and durability behavior.
- Added a machine-readable compatibility ledger with source-version,
  removal-gate, target-release, and recovery-path ownership for retained legacy
  behavior. The sql.js live fallback remains in `0.12.x`; removal is gated for
  `0.13.x`.

### Documentation

- Search engines are pointed at the 18 written guides rather than the 62
  auto-generated API reference pages, which had been outnumbering them more
  than three to one in the sitemap.
- Pages now publish a last-updated date, breadcrumb information, and a correct
  canonical address whether or not the address ends in a slash.
- Preview deployments of the documentation site now refuse indexing outright
  instead of relying on the hosting platform's default.
- The AI-entrypoint files (`llms.txt`, `ai.txt`) take their page order from the
  same source as the sidebar, so the two can no longer disagree, and a page
  missing a description fails the build instead of silently advertising the
  site's generic one.

## [0.12.4] - 2026-07-24

### Added

- Chat errors now carry a stable support code, an incident ID, and the failure
  phase, and a failed turn is styled as a failure rather than as model output.
- Recovery actions on the failed message itself: re-enable a switched-off
  provider and re-run the turn, wait out a rate limit, or jump straight to the
  setting involved.
- Failure details are saved with the message, so a report survives reopening the
  side panel or restarting the browser.
- **Copy diagnostics** beside **Open an issue**, with a matching empty code block
  in the draft to paste into. Generated locally; nothing is uploaded on its own.
- A reference for every error code the extension can show, under Docs → Guides →
  Troubleshooting → Error reports.
- A post-uninstall feedback page. It receives only the extension version and
  interface language — no identifier, no usage data, no chat content.

### Changed

- Reduced the packaged extension size by dropping a duplicate SQLite WASM binary
  and a redundant bundled PDF worker (Chrome package about 6.3 MB down to about
  4.3 MB), with no change to features or behavior.
- Selected the persistence owner for each browser at build time so a build ships
  only its own owner path — the Chromium offscreen document or the Firefox
  background page — instead of carrying both.
- Raised the minimum supported Chrome version to 116, the real floor for the
  OPFS SQLite persistence backend, so the requirement is stated honestly.
- Consolidated provider HTTP error handling into one shared path for consistent
  status codes, retry hints, and user-facing messages across providers.
- Every bug-report draft now carries the same environment details, paste block,
  privacy note, and length safeguards, wherever it was started from.
- One report action per failed turn instead of two with different detail.
- Recovery buttons stop being offered once a failure is over an hour old, so
  scrolling back cannot re-run an old turn or change a provider setting by
  accident. The link to the relevant setting stays.
- Diagnostic self-tests are shared briefly between requests, so viewing several
  failed messages no longer repeats the same provider checks. **Run self-tests**
  always measures fresh.
- Bumped package version to `0.12.4`.

### Fixed

- Provider errors now identify the provider, model, sanitized base URL, and HTTP
  status, while keeping credentials and raw upstream responses private.
- Disabled providers can no longer serve chat, selection-action, RAG
  reformulation, or model-warmup requests from a stale model selection.
- Provider adapters recognize missing or unloaded models, context limits,
  unsupported input, memory exhaustion, rate limits, overload, and interrupted
  streams without exposing raw responses. Filesystem-shaped model IDs redact
  local account names in drafts.
- Reports read the provider's on/off state instead of inferring it, and label a
  duration measured against an unreachable provider as time-to-failure.

## [0.12.3] - 2026-07-23

### Added

- Added OpenRouter support and normalized remote-provider handling, including
  durable replay of provider reasoning metadata across tool calls and restarts.
- Added a versioned, validated provider RPC boundary for configuration,
  connection tests, and model discovery, with authorization, safe errors,
  timeouts, and end-to-end cancellation.
- Added a provider-neutral onboarding flow and local diagnostics for connection,
  storage, permissions, and browser compatibility.
- Added a single-owner OPFS SQLite persistence backend with verified migration
  and packaged-browser persistence benchmarks for Chrome and Firefox.
- Added durable SQLite checkpoints for native and prompt-based tool loops, with
  same-request recovery after MV3 service-worker restarts.
- Added native Anthropic Messages API support for user-added providers,
  including streaming, images, tool calls, and manual model IDs.
- Added session tags, explicit message forks, and a local-data inventory with
  backup and wipe controls.

### Changed

- Rebuilt the settings and maintenance experience with intent-based navigation,
  searchable settings, consistent controls, improved responsive layouts, and
  clearer status and recovery feedback.
- Centralized provider capability detection and model routing so saved mappings
  and runtime evidence remain the source of truth.
- Marked custom provider setup as Beta to reflect its first public release and
  distinguish it from verified built-in providers.
- Limited verified built-in provider profiles to Ollama, LM Studio, and
  llama.cpp; other compatible endpoints now use the custom-provider flow.
- Unified composer context controls and RAG chunking, simplified message edits,
  and disabled chat-memory indexing by default for new profiles.
- Added Ollama model capability overrides and made model refresh invalidate
  cached capability details.
- Adopted the TypeScript 7 compiler and reduced build and test times.
- Bumped package version to `0.12.3`.

### Fixed

- Fixed provider state races involving saves, model refreshes, tool probes,
  provider switching, and stale RPC responses.
- Fixed provider removal confirmation remaining open and retargeting another
  provider after a successful removal.
- Fixed backup import and reset flows for encoded settings, open database
  handles, and loading-state recovery.
- Fixed interrupted chat persistence, atomic message saves, provider error
  attribution, alternating tool-result roles, and native llama.cpp tool loops.
- Fixed provider lifecycle requests using inconsistent base URLs, failed model
  details being cached as successful empty data, and invalid runtime payloads
  leaving message channels open.

### Security

- Upgraded PostCSS to `8.5.16`, removing the vulnerable docs-build dependency
  path reported in `GHSA-6g55-p6wh-862q`.
- Kept provider API keys and other private provider state in device-local
  storage and excluded them from backups.
- Redacted private values from diagnostics and restricted runtime messages to
  authorized extension surfaces.
- Sanitized print and PDF export content and bound sensitive browser-tool grants
  to their approved origin.

## [0.11.27] - 2026-07-01

### Added

- Unified chat search across session titles and message content, with localized
  empty and clear-search states.
- S4 vector durability smoke coverage: persist a chunk, reload the module graph,
  and verify similarity search still finds it.
- Competitor comparison pages for the documentation site.
- OpenAI-compatible provider round-trip smoke coverage:
  stream a response, persist the assistant reply, reload the SQLite facade, and
  assert the reply survives.
- SEO foundation docs: quick start, privacy, FAQ, and Ollama CORS troubleshooting
  pages, with FAQPage structured data and higher-signal homepage retrieval copy.
- An always-visible context-state pill and pre-send context preview covering page tabs, attached files, local knowledge, and web search.
- A live model-tools inventory in Privacy & permissions showing family and browser-permission availability.
- An in-panel provider setup flow for first-run connection failures and empty model lists.
- Optional, permission-gated tools for recently closed tabs/windows and synced-device sessions. Session reads honor unreadable and never-read URL exclusions.
- Automated 0.10.3 provider-storage upgrade contracts and a `verify:release` gate.
- A guarded `tabCapture`/offscreen feasibility contract documenting browser and product blockers before capture UI ships.
- Permissions & privacy panel (Options + chat popover) with optional, on-demand browser permissions and feature-flag gating.
- Global keyboard shortcut and omnibox (`olc`) quick-ask to open and send to the side panel.
- Notifications and reminders.
- Page screenshot into vision chats, with optional auto-attach for vision models.
- Browser knowledge: optional RAG over bookmarks/history that honors exclusion scope.
- Per-site content-extraction profiles and tab-group workflows.
- Artifact previews (canvas) with per-artifact downloads.
- Prompt template variables.
- Model-callable tools `save_artifact` (write generated text to disk) and `capture_screenshot`, plus a multimodal tool-result path.
- Per-model and per-family tool governance.
- Session count badge in the chat-sessions sheet header.

### Changed

- Updated shadcn tooling and added restrained scroll fades plus live-status
  shimmer to existing chat and settings surfaces.
- AI-readable docs now remove MDX `export const` data and SEO-only FAQ markup
  while preserving the rendered documentation prose.
- Polished the prompt sheet, options tab naming, sources icon, and compact
  scroll-to-bottom control.
- Bumped package version to `0.11.27`.
- Local OpenAI-compatible `401`/`403` failures now point users at CORS/origin
  setup instead of misleading API-key guidance when the provider URL is local.
- Docs site upgraded to Astro 7 and Starlight 0.41, with the Mermaid markdown
  hook moved to Astro's current markdown processor API.
- RAG, page/tab context, and web results now share one grouped Sources sheet per answer.
- Settings navigation is grouped by user intent while preserving existing tab ids, deep links, and persisted storage keys.
- Technical labels now use plain-language names such as Knowledge & web, Knowledge storage, Page & tabs, and Data & backup.
- Privacy is a first-class settings group with an explicit local-storage overview.
- Streaming follows output without restarting smooth-scroll animations, and returning to the bottom no longer waits 300 ms.
- Queued assistant replies use a stable message-shaped loading skeleton.
- Optional-permission switches now react immediately when access is granted or revoked from browser extension settings.
- Chrome-only manifest permissions are omitted from Firefox builds at generation time.
- Chat header, session selector, semantic search, provider status, embedding status, and export controls use a quieter compact icon treatment.
- The per-session export shortcut no longer occupies the chat header.
- Long-running model/embedding fetches now time out instead of hanging.
- RAG and background memory context capped to the configured character budget.
- Message-router payloads centrally parsed and validated.
- Alarms permission made optional; removed the unbuilt prompt-chaining flag.

### Fixed

- Selection Actions now preserve configured model system instructions and
  requested output language instead of biasing extraction results toward English.
- Message footers use explicit export and delete actions instead of ambiguous
  ellipsis menus, and chat-memory sources use a primary-colored user icon.
- Session titles now truncate through CSS without clipping focus rings, chat
  search resets cleanly, and the scroll-to-bottom button hides near the end.
- Browser smoke verification no longer calls the deleted Firefox manifest post-processing script.
- Browser automation now serializes TSX callbacks safely, waits for fonts before screenshots, and completes live Chromium/Firefox chat checks.
- Firefox builds declare no extension data collection and no longer emit the missing declaration warning.
- SQLite durability hardened: foreign keys on (cascade deletes) and an explicit flush path on unload/restart.
- HNSW vector index reloads on service-worker restart and tolerates duplicate ids; vector deletes reconciled across stores.
- "Reset" now wipes provider API keys and no longer skips string-keyed modules.
- Content extraction restores patched `fetch`/XHR instead of leaving the host page rewrapped.
- Streaming: error path keeps the message id, and abort is keyed per-stream so concurrent chats don't cancel each other.
- Scoped the per-token re-render storm to the active session.
- Message delete now asks for confirmation.

## [0.10.3] - 2026-06-20

### Added

- i18n-backed settings search index that searches translated labels, descriptions, and visible child strings instead of only hand-written headings.
- Ranked settings search with case/diacritic/punctuation normalization, partial-token matching, and typo-tolerant fuzzy matching for common misses like `provder`, `ollma`, and partial queries like `prese`.
- Search coverage for provider controls, prompt templates, keyboard shortcuts, guides, reset modules, reset danger zone, embedding storage stats, semantic search, cache, ANN, and advanced embedding search controls.
- Cmd/Ctrl+K shortcut on the options page to focus settings search, plus compact placeholder-based search hints for smaller screens.

### Changed

- Settings search results now show the matching translated child text with parent context, then deep-link to the owning tab and focus/highlight the concrete control where possible.
- `useChat` now delegates turn lifecycle work to `useChatTurnController`, keeping the public hook focused on wiring state into the chat UI.
- Chat composer attachment handling, file-upload pipeline work, and provider settings panels were split into smaller focused modules without changing storage keys or public behavior.

### Fixed

- Settings search now finds presets, browser settings, base URL/API key provider controls, prompt/shortcut/guide text, and embedding search internals that were previously missed.
- Search deep links no longer stop at the right tab for many controls; focus IDs were added across settings cards, fields, reset rows, guide rows, shortcut rows, and provider controls.
- Duplicate `search-limit-topk` focus targets between Context and Embeddings were separated so highlights land on the intended control.

## [0.10.2] - 2026-06-16

### Added

- Provider-agnostic web search tool (`web_search`) for tool-capable models, gated behind device-local settings and exposed as one model-visible tool regardless of backend. Initial backends are SearXNG, Brave Search, and Tavily.
- Local SearXNG Docker Compose setup under `searxng/` for private development/testing with JSON search enabled.
- Web search settings in the Context tab: enable toggle, provider selector, API key/endpoint fields, safe-search, result count, SearXNG page count, beta badge, provider base URL transparency, and test search.
- Chat composer globe toggle for enabling/disabling web search without leaving the chat.
- Settings registry, settings search, per-section reset, preset previews, and one-click presets for common configuration profiles.
- Lenient chat import salvage path that keeps recoverable sessions and reports per-session diagnostics instead of dropping whole imports.

### Changed

- Documentation domain moved to `https://www.ollamaclient.in/`.
- Documentation updated for image input, browser-context tools, and model capability gating.
- Tool guidance now tells models to use `web_search` for current/time-sensitive facts, include the current date in search planning, and cite returned URLs.
- Web-search results are normalized, capped, and treated as untrusted snippets before being returned to the model.
- Web-search sources now split used and unused results, show richer metadata, and keep source identity stable when multiple tool runs return the same URL.
- Web-search backends now support time-range filtering where available and dedupe normalized URLs before result caps are applied.

### Fixed

- Thinking-only tool responses now surface as the visible assistant answer instead of falling through to the generic "no final answer" fallback.
- Ollama and LM Studio provider capability docs now report tool-calling support correctly; Ollama model-level tools still require the model's reported `tools` tag.
- Settings batch writes now fail fast if scalar and field-level writes are mixed for the same storage key instead of silently dropping one write.
- Settings `focus` URL params are cleaned up after use so tab changes do not retry stale highlights.

## [0.10.1] - 2026-06-13

### Added

- Tool calling runtime (foundation): tool-capable models can call internal tools mid-conversation, with the calls and results round-tripped through both provider adapters (Ollama native `tools` + `tool`-role results; OpenAI-compatible `tools`/`tool_calls`). Gated on the model's resolved `toolCalling` capability — non-tool models are completely unaffected.
- Provider-agnostic, MCP-ready architecture: a `ToolSource` abstraction with a `ToolRegistry` that aggregates sources and routes calls by name. Internal tools are the first source; a future MCP server registers as another source with no change to the adapters, the tool loop, or the UI.
- Internal tools, all running locally: `rag_search` (past-conversation memory), `file_search` (uploaded/indexed documents), `current_tab` (active tab's readable text, incl. YouTube transcript), `list_tabs` + `read_tab` (enumerate and read any open tab by id or title/URL — answer about any tab without adding it through the tab-context UI), and `selected_text` (most recent page selection). Tab tools inject the content script on demand, so tabs opened before the extension load are read without a refresh. They honor the user's excluded-URL settings and explain gracefully when a tab is a browser-internal page (chrome://, web store) rather than failing.
- Transparency: the chain-of-thought reasoning trace now shows each tool run live (name, running/done/error status, and the sources it looked at), so it is always visible what the extension is doing on the user's behalf.
- Image / vision input: attach images to a chat message for vision-capable models. Drag-and-drop, file picker, and clipboard paste are supported; staged images appear in the composer's attachment sheet (reusing the file-attachment UI) and as click-to-enlarge thumbnails in sent messages.
- Image attach is gated on the selected model's resolved `vision` capability — non-vision models show a clear blocked state pointing at the model-menu capability override.
- Provider adapters send images in each provider's native format: Ollama `images` (base64), OpenAI-compatible `image_url` content parts.
- Images persist with the chat (reused `files` table, no schema migration) and reopen with previews.
- Configurable per-image size cap on the options page (default 10MB). Supported formats are PNG, JPEG, and WebP; HEIC/HEIF shows a specific "export as JPEG/PNG" message. Strings translated into all supported locales.
- Model capability detection foundation: a normalized `ModelCapabilities` layer (`text`, `vision`, `tool calling`, `reasoning`, `context length`) resolved per model with a `source` and `confidence`, layered as **user override → model metadata → provider default**.
- Capability detection across all providers: Ollama `/api/show` capability tags (high confidence), LM Studio model `type` (`vlm`/`embeddings`, medium confidence), and provider defaults elsewhere. Unknown capabilities resolve to off — never enabled on a guess.
- Per-model capability badges in the model menu (completion, vision, tools, thinking, embeddings) with tooltips, fetched only while the menu is open and cached.
- Manual capability overrides: a Model Capabilities sheet for models whose provider can't self-report, to declare vision/tools/etc. by hand. Overrides persist per model and are sync-safe. Translated into all supported locales.

### Changed

- Tool calls are now inspectable in the reasoning trace: each tool step shows its name, status, the input arguments the model passed, and a preview of the output (or the error / sources / "trimmed" note). The panel auto-expands while a tool is running and collapses once the answer streams.
- Reasoning ("thinking") is now shown inline and live instead of behind a click-to-open popover. It auto-expands while the model is thinking — so on reasoning models like qwen3, where the long thinking phase used to look frozen with the answer appearing all at once, the live reasoning is now visible and scrolls as it streams; it collapses once the answer starts and can be toggled anytime.
- When tools are offered to a model, the system prompt now names them and tells the model to call them for "current page / this video / my files / open tabs / selected text" questions. Without this, capable models sometimes replied "I can't access your tabs" instead of calling the tool. (Reasoning-distill models such as deepseek-r1 still tag `tools` but call them unreliably — prefer qwen3 / llama3.x for tool use.)
- Tool results are now trimmed to a configurable per-result character cap (default 10,000) before the model reads them, so a long page, transcript, or document dump no longer balloons the prompt and stalls generation on a laptop. When a result is trimmed it is shown in the reasoning trace ("result trimmed — change limit in Settings → Context") and the limit is adjustable on the options page.
- Model tool-capability is cached per session instead of re-fetched (`/api/show`) on every message, cutting pre-stream latency and request churn.
- Each tool call has a 60s timeout; a hung tool degrades to an error result instead of blocking the chat.
- Browser tab access now defaults to **on** so tab context and the tab tools work out of the box (still toggleable from context settings / options).
- Sending a message now shows the "Thinking…" state immediately. Previously the indicator only appeared after pre-stream work (RAG embedding, vector search) finished, so a slow context build looked like nothing was happening.
- `read_tab` now treats a stale tab id as recoverable: it refreshes readable tabs and falls back to the active readable tab when possible, instead of surfacing a hard tool error.
- Tool-call status icons and labels were tightened so provider health, embedding health, exports, context controls, stop generation, and session drawer actions read correctly at a glance.
- Provider errors now surface a clean, human-readable message in chat instead of the raw provider response body (the raw text is kept for diagnostics only).
- OpenAI-compatible providers no longer default to `https://api.openai.com/v1`; a blank base URL falls back to a local endpoint so a misconfigured provider never silently sends data to a cloud API.

### Notes

- The tool exchange is ephemeral, mirroring RAG context injection: only the final answer and the tool-run trace persist — no schema migration and no new message rows.
- Architecture is MCP-ready: a future MCP server registers as another tool source with no change to the adapters, loop, or UI.

### Fixed

- Image attach no longer false-blocks on the first try while the selected model's vision capability is still being detected.
- Capability override sheet: an external (Chrome-sync) update no longer overwrites unsaved edits, and a failed save keeps the sheet open and surfaces the error instead of failing silently.
- Per-model capability overrides are written through a serialized queue so two rapid saves can't drop one another.
- Reranking no longer silently drops documents that lack an embedding; they keep a neutral score instead of being removed from results.

## [0.8.0] - 2026-06-10

### Added

- Selection Actions: selected page text now opens a local AI action toolbar with Summarize, Rewrite, Shorten, Fix Grammar, Explain, Extract Action Items, Translate to English, and Custom Prompt actions.
- Floating result panel with streaming output, retry/cancel, copy, Open in Chat, and preview-first Replace/Insert controls.
- Safe page editing helpers for `input`, `textarea`, and simple single-block `contenteditable` selections. Generated output is inserted as plain text only so page UI and heading/list structure are preserved.
- Selection Actions settings for enablement, minimum selected characters, and enabled action list.
- Thinking/reasoning model support in the selection overlay: live "Reasoning…" section with animated pulse indicator auto-expands during streaming and collapses when done.
- Inline model selector in the panel header (same row as title); filters out embedding models; syncs with sidebar model selection.
- Dev-only Theme Lab for tuning sidebar, chat, composer, message, and control tokens live during local development.
- Context preview sheets for selected tabs, RAG sources, and attached files with searchable tab context and scrollable extracted text previews.
- Tab count badge on the context menu icon shows how many tabs are active in the current context.
- Copy button on each RAG source and tab context chunk (inside the sources sheet) for quick content copying.
- Copy button on expanded file attachment previews in the composer attachment sheet.
- Markdown rendering in the selection overlay thinking/reasoning panel during streaming.

### Changed

- Selection overlay fully rewritten as a React component (`SelectionOverlayApp`) mounted inside the shadow DOM, replacing the prior imperative content-script logic. State is managed by a `useReducer` state machine; stream lifecycle is handled imperatively to avoid declarative/imperative conflicts.
- Selection overlay panel split into focused sub-components: `PanelHeader`, `PanelThinking`, `PanelFooter`, `SelectionPanel`, `SelectionToolbar`.
- Panel uses shadcn `Card` and `buttonVariants` for design-system consistency with the rest of the extension.
- Shadow DOM CSS extracted to `overlay-shadow-styles.ts`; stream chunk/done/error logic extracted to `overlay-stream.ts`; content script reduced from 966 to ~530 lines.
- `SourceAccordionItem` renamed to generic `AccordionCard` with an optional `metadata` prop — reusable outside the RAG/source context.
- `MessageSourcesSheet` now uses `PreviewSheet` as its structural shell, eliminating the duplicated sheet/header layout.
- `PreviewSheet` body wrapped in a bounded flex scroll container so content always scrolls within the sheet height rather than overflowing it.
- Accordion item content areas (RAG chunks, tab context) capped at `min(16rem, 40vh)` with vertical scroll, matching the attachment preview behaviour.
- Sidebar, chat transcript, composer, message footer, run details, and session metrics now use the token-driven compact UI system.
- Chat action buttons now render from shared tooltip/action primitives with smaller icon sizing and compact overflow behaviour.
- Session metrics moved into the chat header as a compact metric trigger with a short popover summary.
- File attachments in the composer now sit in a compact horizontal rail; attachment list and prompt selector dialogs replaced with right-side sheets.
- `IconBadge` component extracted to deduplicate the icon + count badge pattern used across context buttons.
- Icon sizes standardised to `icon-xs` for thumbs up/down feedback and source-chunk action buttons.
- Chat/session stores, content scripts, provider settings, and selection-action UI split into smaller focused modules.
- Magic-number timeouts extracted into named constants.

### Fixed

- Selection toolbar not reappearing after closing the overlay and re-highlighting text on the same page.
- Shorten, Cancel, and more-menu actions broken in the selection overlay due to a stream lifecycle conflict between a declarative `useEffect` controller and imperative `setTimeout(startStream)` calls. Resolved by removing the `useEffect` controller entirely.
- Selected text now included in the message when opening a selection result in chat, with a separator between the quoted text and the action output.
- Streaming renders in the selection overlay throttled to prevent layout thrash on fast-arriving chunks.
- Shadow DOM CSS variables now isolated from host-page design tokens by pinning all tokens with concrete OKLCH values on the container element.
- Tailwind rem-based sizing fixed on pages with non-standard root font-size (e.g. YouTube) by overriding spacing, text, and radius with absolute `px` values.
- Toolbar/panel placement corrected for pages that apply CSS `transform` to ancestor elements.
- Reasoning trace state now distinguishes thinking from answering and avoids duplicate streaming indicators.
- Context injection now respects selected page/RAG state instead of leaking stale context across conversations.
- Chat history now uses the SQLite facade only; the Dexie chat-history fallback has been removed.
- Left border removed from PDF message export cards.
- Extra padding on guides page and prompt list.
- Session metric now centred in the chat header.
- File chip sizing and composer attachment rail layout.
- Embedding models filtered from the panel model selector using the same `isEmbeddingModel` check as the sidebar.
- Shadow DOM CSS variables now isolated from host-page design tokens (YouTube, etc.) by pinning all tokens with concrete OKLCH values on the container element.
- Tailwind rem-based sizing (`h-7`, `size-*`, `gap-*`) fixed on pages with non-standard root font-size (e.g. YouTube `html{font-size:62.5%}`) by overriding `--spacing`, `--text-xs`, and `--radius` with absolute `px` values.
- All remaining `rem` values in shadow DOM custom CSS replaced with `px` so sizing is consistent across all host pages.
- Toolbar/panel placement corrected for pages that apply CSS `transform` to ancestor elements (creates a shifted fixed-positioning context); drift is measured and compensated after initial placement.
- Tooltip dark mode background uses card colour instead of foreground in shadow DOM context.
- Tooltip arrow hidden in shadow DOM.

## [0.7.3] - 2026-06-02

### Added

- Standardized error handling across all background handlers, providers, and storage layers with typed error envelopes and centralized `error-handler.ts`.
- Improved user-facing error display with guidance text mapped to common failure modes (connection refused, model not found, auth errors, etc.).

### Fixed

- System prompt now autosaves on change;
- Astro docs BaseLayout: replaced invalid Tailwind v4 `supports-[backdrop-filter]` syntax with standard `supports-backdrop-filter`.
- Theme toggle button on mobile screens: switched from duplicate `id` attributes to `data-theme-toggle` + `querySelectorAll` so multiple toggle instances work correctly.

## [0.7.2] - 2026-06-01

### Fixed

- YouTube watch pages now extract only the video title and transcript instead of falling back to generic page content.
- YouTube transcript extraction now supports modern transcript panels, legacy segment renderers, and caption-track fallback data.
- Udemy lecture pages now try the transcript panel first and fall back to normal page extraction when no transcript is available.
- Removed stale provider configs, such as OpenAI entries no longer present in the provider UI, from saved provider settings.
- Restored the lockfile dependency resolution for frozen CI installs.

### Changed

- Tab-context retrieval now respects the configured maximum context budget during RAG retrieval.
- Local development logging defaults to debug level for easier extraction troubleshooting.

## [0.7.1] - 2026-05-30

### Added

- Zod runtime validation across all JSON.parse sites in provider, storage, and prompt-import paths.
- Structured logger (`src/lib/logger.ts`) replacing ad-hoc `console.*` calls throughout the background, provider, and storage layers.
- `pnpm verify` convenience script: `pnpm typecheck && pnpm lint:check && pnpm test:run`.

### Changed

- Provider factory: replaced `if/else if` chain with `Record<ProviderId, ProviderConstructor>` lookup.
- Docs synced: README, AGENTS.md, and docs-src version/LOC references updated for 0.7.1.

### Fixed

- Removed catch-and-silence patterns in provider error handling — all catch blocks now log through the structured logger.

## [0.7.0]

### Added

- Chrome extension package localization metadata (`default_locale`, manifest `__MSG_*` substitutions, and `_locales` messages) so Chrome Web Store can detect supported languages.
- 0.7.0 frontend foundation: app-owned layout, form, settings, and feedback primitives that sit above shadcn/Base UI so preset refreshes do not own product behavior.
- Data-display primitives for repeated provider, model, source, file, metadata, context preview, command item, and info-list patterns.
- React Hook Form-safe controlled wrappers for number inputs, sliders, text inputs, textareas, selects, and switches.
- Internal frontend design-system documentation and visual-smoke screenshot capture for options/sidepanel light, dark, and long-locale checks.
- Selection button overlay that captures selected text and delivers it to the side panel chat via the background port.
- Composer context preview showing selected text before sending.
- `src/i18n/resources.ts` is now build-generated from `src/locales/` by `tools/generate-i18n-resources.ts`. It is `.gitignored` and regenerated by `pnpm prepare` (so a fresh install produces it) and by `pnpm dev`/`build`/`package` (which chain `pnpm generate:resources &&` first).
- `.husky/pre-push` running the full `pnpm test:run`; `pre-commit` no longer runs the full suite, only `test:related` via lint-staged. Commits got faster, the safety net moves to push.

### Changed

- Embedding test tools split into two standalone `SettingsCard` components (`EmbeddingTestGeneration`, `EmbeddingTestSearch`) with `modelExists` guard internalized.
- Fixed uneven card gap in embedding settings by removing stray spacer text nodes.
- Bumped package version to `0.7.0`.
- Chrome Web Store locale metadata is now generated from `src/locales/<lang>/translation.json` extension blocks, making `src/locales` the single source of truth for app translations and extension package localization.
- Newly synced locale keys now have localized copy across supported languages instead of English fallback text.
- Migrated high-churn settings surfaces to shared layout/settings primitives, including model parameters, context settings, RAG retrieval controls, text splitting, embedding search/limits/generation, storage stats, database management, and search empty states.
- Moved control-density sizing and slider cursor behavior out of global CSS fallbacks and into tokenized utilities / component-level classes.
- Removed dead code: `src/lib/rag/core/` (browser-RAG interface scaffolding never wired up), the orphan `src/stores/speech-store.ts` (live store is `src/features/chat/stores/speech-store.ts`), `src/contents/selection-button.tsx`, `src/background/migrations/rag-quality-migration.ts`, `src/components/ui/sidebar.tsx`, `src/scripts/verify-rag.ts`, `src/contents/i18n-lite.ts` (had zero importers; the live selection-button content script carries its own inline translations), and an unregistered provider stub that was never wired into the factory, default providers, or registry.
- Pruned 29 unused shadcn primitives from `src/components/ui/` and removed the corresponding npm deps (`embla-carousel-react`, `input-otp`, `react-resizable-panels`, `recharts`, `sonner`, `vaul`) — install tree drops by 39 packages.
- Removed the blanket `src/components/ui/**` lint override in `biome.json`; remaining vendored-shadcn a11y exceptions are now per-line `// 
` comments inside the offending files.
- Manifest (CSP, host permissions, web-accessible resources, gecko settings) is no longer duplicated in `package.json`; `wxt.config.ts` is the single source of truth.
- Migrations consolidated under `src/lib/migration/` (moved `embedding-dimension-migration.ts` over from `src/background/migrations/`, which is now gone).
- `MESSAGE_KEYS.OLLAMA` map trimmed to keys whose string value *actually* differs from `MESSAGE_KEYS.PROVIDER` (8 entries instead of 17). The dispatcher in `src/background/index.ts` shed the now-dead duplicate `case` arms — those compiled to the same string and were unreachable.
- Provider factory: replaced the `if/else if` chain that picked OpenAI-compatible subclasses with a `Record<ProviderId, ProviderConstructor>` lookup; collapsed `getProvider` and `getProviderWithConfig` to share one `instantiate(config)` helper.
- TypeScript target bumped to ES2022; surfaced a real latent class-field initialization bug in 5 OpenAI-compatible provider subclasses (`override capabilities = { ...this.capabilities, ... }` read the child's uninitialized slot under `useDefineForClassFields`). Each capability merge moved into the subclass constructor.
- `src/types/index.ts` (568 lines) split into six domain files (`chat`, `model`, `messaging`, `errors`, `content-extraction`, `ui-state`); `index.ts` is now a re-export barrel so the 98 existing `@/types` importers keep working.

### Removed

- `*.tsx`, `types.ts`, `index.ts` from `vitest.config.ts` coverage `exclude`. Coverage reports were hiding every UI component, type file, and barrel. They now reflect reality.

### Docs

- AGENTS.md, README, and CHANGELOG synced to reflect the actual repo layout and provider list.

## [0.6.5] - 2026-05-20

### Added

- Settings deep-links so other surfaces can open the options page at a specific section.
- Grounding mode plus configurable per-conversation context limits.
- Tab-content extraction wired into chat context.
- Tab-extraction inspector for debugging page content capture.
- Cross-browser verification automation (`pnpm verify:browser-smoke`, `pnpm verify:browser-automation`) covering CSP, manifest permissions, and an optional Ollama connectivity check.

### Changed

- Migrated shadcn primitives to the `base-mira` preset on Tailwind v4 across sidepanel and options for consistent design tokens.
- Trimmed unused dependencies as part of the shadcn preset migration.
- Standardized status styling and replaced ad-hoc emoji status indicators with shared status components.
- Aligned options and sidepanel UI on shared shadcn preset tokens.
- Expanded extension CSP to allow remote provider endpoints and added in-UI connection-troubleshooting hints.
- Hardened streaming-message updates against partial-state races.
- Extracted-tab content viewer is now a scrollable modal; extracted HTML is sanitized before display.

### Fixed

- Chat-stream now handles unexpected runtime-port disconnects without leaving the UI in a stuck loading state.
- Slider behavior and several lint violations introduced during the shadcn migration.
- i18n strings added for the extracted-tab context popup and the context-settings screen.

## [0.6.2] - 2026-04-05

### Added

- Multi-provider model support with explicit provider capabilities and routing for Ollama, LM Studio, llama.cpp, and additional providers (vLLM, LocalAI, KoboldCPP).
- Full backup/export and restore flows with manifest versioning, partial failure reporting, and ZIP-based data migration.
- Enhanced RAG pipeline features: hybrid search, reranking, quality filtering, feedback blending, recency boosting, and memory-aware retrieval.
- Embedding health and rebuild tooling, including progress feedback, dimension health checks, and model status indicators.
- Search UI enhancements with scoped tabs, result grouping, and dedicated search components.
- Print/PDF export entrypoint and improved export flows.
- Expanded i18n coverage across settings, prompts, feedback, and embedding/RAG controls.
- New welcome screen layout with modular hero/status/features components and refreshed onboarding.

### Changed

- Embedding strategy and storage now track provider/model metadata, support provider-aware fallbacks, and filter search results by embedding model/provider/dimension.
- Model selection and provider settings refactored with SelectedModelRef, provider migrations, and capability-aware UI.
- Chat UI and input UX refined (message bubbles, toolbar, scroll behavior, loading states, and context menus).
- File upload and extraction pipeline simplified for local PDF/DOCX processing.
- UI system migrated/refined with updated shadcn/base components, Tailwind v4 upgrades, and layout/styling polish.
- Settings layout reorganized with better navigation, more granular controls, and migration tooling.
- Storage migrations updated (provider mappings, embeddings, feedback) with clearer diagnostics and safer defaults.

### Fixed

- Embedding model detection, download, and fallback flows with improved status checks and timeouts.
- RAG pipeline edge cases (full mode, empty results) and search ranking inconsistencies.
- Context menu and background handler stability issues.
- Chat streaming jitter, scroll flicker, and race conditions around message updates.
- Tests updated for new provider and embedding metadata.

## [0.6.0] - 2026-02-08

### Added

- Multi-provider support with routing and provider settings (Ollama, LM Studio, llama.cpp).
- Internationalization for provider settings and related UI text.
- RAG enhancements: hybrid search, reranking, quality filtering, async retrieval, and sources UX.
- File attachment viewer in chat.
- Multi-browser build targets via WXT for Chrome MV3 and Firefox MV2.

### Changed

- Settings page layout with sidebar navigation, standardized form fields, and improved UI consistency.
- Embedding strategy updates with provider-aware embeddings and enforced fallbacks.
- Model management cleanup, including removal of model pull and embedding download UI.
- Chat streaming and handler refactors for improved behavior and clarity.
- Provider display tweaks (full version labels, model name truncation cleanup).

### Fixed

- Embedding model name normalization and more robust model checks.
- Legacy Ollama base URL synchronization for provider detection.
- Branch navigation logic in chat message footer.
- Minor i18n text cleanup and translation updates.

### Documentation

- Comprehensive docs refresh for v0.6.0, including RAG and WXT migration updates.

[Unreleased]: https://github.com/Shishir435/ollama-client/compare/0.13.3...HEAD
[0.13.3]: https://github.com/Shishir435/ollama-client/compare/0.13.2...0.13.3
[0.13.2]: https://github.com/Shishir435/ollama-client/compare/0.13.1...0.13.2
[0.13.1]: https://github.com/Shishir435/ollama-client/compare/0.13.0...0.13.1
[0.13.0]: https://github.com/Shishir435/ollama-client/compare/0.12.8...0.13.0
[0.12.8]: https://github.com/Shishir435/ollama-client/compare/0.12.7...0.12.8
[0.12.7]: https://github.com/Shishir435/ollama-client/compare/0.12.6...0.12.7
[0.12.6]: https://github.com/Shishir435/ollama-client/compare/0.12.5...0.12.6
[0.12.5]: https://github.com/Shishir435/ollama-client/compare/0.12.4...0.12.5
[0.12.4]: https://github.com/Shishir435/ollama-client/compare/0.12.3...0.12.4
[0.12.3]: https://github.com/Shishir435/ollama-client/compare/0.11.27...0.12.3
[0.11.27]: https://github.com/Shishir435/ollama-client/compare/v0.10.3...0.11.27
[0.10.3]: https://github.com/Shishir435/ollama-client/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/Shishir435/ollama-client/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/Shishir435/ollama-client/compare/v0.8.0...v0.10.1
[0.8.0]: https://github.com/Shishir435/ollama-client/compare/v0.7.3...v0.8.0
[0.7.3]: https://github.com/Shishir435/ollama-client/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/Shishir435/ollama-client/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/Shishir435/ollama-client/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/Shishir435/ollama-client/compare/v0.6.5...v0.7.0
[0.6.5]: https://github.com/Shishir435/ollama-client/compare/v0.6.2...v0.6.5
[0.6.2]: https://github.com/Shishir435/ollama-client/compare/v0.6.0...v0.6.2
[0.6.0]: https://github.com/Shishir435/ollama-client/releases/tag/v0.6.0
