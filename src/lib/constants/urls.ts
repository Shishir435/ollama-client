/**
 * External URLs used throughout the extension.
 * Keep all hardcoded links here so they can be updated in one place.
 */
const DEFAULT_DOCS_HOME = "https://www.ollamaclient.in"
const DOCS_HOME = DEFAULT_DOCS_HOME.replace(/\/+$/, "")

export const CHROME_WEB_STORE_ID = "bfaoaaogfcgomkjfbmfepbiijmciinjl"

export const EXTERNAL_URLS = {
  DOCS_HOME,
  UNINSTALL_FEEDBACK: `${DOCS_HOME}/goodbye`,
  GITHUB_ISSUES: "https://github.com/Shishir435/ollama-client/issues",
  GITHUB_NEW_ISSUE: "https://github.com/Shishir435/ollama-client/issues/new",
  CHROME_REVIEWS: `https://chromewebstore.google.com/detail/${CHROME_WEB_STORE_ID}/reviews`,
  FIREFOX_REVIEWS:
    "https://addons.mozilla.org/firefox/addon/ollama-client/reviews/",
  /** Followed by the id the Edge store gave the extension. */
  EDGE_STORE_ITEM: "https://microsoftedge.microsoft.com/addons/detail/",
  OLLAMA_DOWNLOAD: "https://ollama.com/download",
  SETUP_GUIDE: `${DOCS_HOME}/guides/provider-setup/`,
  I18N_DISCUSSION_GITHUB:
    "https://github.com/Shishir435/ollama-client/discussions/"
} as const
