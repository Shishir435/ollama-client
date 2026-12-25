import { defineContentScript } from "wxt/utils/define-content-script"
import { startPageScript } from "@/features/find-by-meaning/page-script"

/** Injected into a tab only when the user searches that page. */
export default defineContentScript({
  matches: ["<all_urls>"],
  registration: "runtime",
  main() {
    const view = window as Window & { __olcFind?: boolean }
    if (view.__olcFind) return
    view.__olcFind = true
    startPageScript()
  }
})
