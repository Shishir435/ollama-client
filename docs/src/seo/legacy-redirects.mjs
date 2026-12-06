/** Legacy URLs shared by the static fallback and the Vercel HTTP redirects. */
export const LEGACY_REDIRECTS = {
  "/architecture": "/concepts/architecture/",
  "/ollama-setup-guide": "/guides/provider-setup/",
  "/privacy-policy": "/legal/privacy-policy/"
}

// The two retired audits still have exact copies in the original docs tree.
const archive =
  "https://github.com/Shishir435/ollama-client/blob/c931a4813383dc6a3399575e46bdaae7e13f996c/docs"

export const LEGACY_FILE_REDIRECTS = {
  "/architecture.md": "/concepts/architecture/",
  "/providers.md": "/guides/provider-setup/",
  "/rag.md": "/guides/context-and-tools/",
  "/rag-browser-core.md": `${archive}/rag-browser-core.md`,
  "/page-assist-rag-ocr.md": `${archive}/page-assist-rag-ocr.md`,
  "/sitemap.xml": "/sitemap-index.xml"
}
