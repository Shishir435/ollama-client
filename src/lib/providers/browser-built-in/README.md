# Browser built-in chat

The Prompt API adapter uses the persistence host as its document context. The
provider card acquires the browser's required user activation when it prepares
a model. Browser-managed prerequisites and eviction behavior need live
validation on eligible hardware.

References checked 2026-10-16:

- [Official Prompt API guide](https://developer.chrome.com/docs/ai/prompt-api):
  availability, initial prompts, streaming, AbortSignal and session destruction.
- [Built-in AI prerequisites](https://developer.chrome.com/docs/ai/get-started):
  downloadable/downloading/available states, activation, hardware and language limits.
- [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen):
  one document per extension/profile and runtime-only extension API access.
- [Prompt API explainer](https://github.com/webmachinelearning/prompt-api):
  document/worker constraints; extension worker exposure may differ by browser.
- [Google WebMCP sample](https://github.com/GoogleChromeLabs/webmcp-extension):
  experimental tool-use flag requirement.

The public guide excludes web workers, while Google's extension guidance mentions
broader extension-context exposure. We deliberately use a document and runtime
detection, rather than relying on worker availability in any particular browser.
Static checks/builds do not establish live model execution or cross-browser
support. Manual acceptance on eligible hardware must still cover download,
streaming, Stop, panel closure, worker recovery, and absent/removed models.
