interface ContentScriptWindow extends Window {
  __providerContentScript?: boolean
  __ollamaContentScript?: boolean
}

/**
 * Marks the page as already holding the content script, so a second injection
 * does not listen twice. Safe to call multiple times.
 */
export const installContentScriptMarkers = (): void => {
  const page = window as unknown as ContentScriptWindow
  page.__providerContentScript = true
  // Legacy marker for older debug tooling.
  page.__ollamaContentScript = true
}
