import { useEffect } from "react"
import { action } from "@/lib/browser-api"

const clearWhenShown = (): void => {
  if (document.visibilityState !== "visible") return
  void action?.setBadgeText({ text: "" }).catch(() => undefined)
}

/** Remove the toolbar's "answer ready" mark once a chat is on screen. */
export const useClearAnswerBadge = (): void => {
  useEffect(() => {
    clearWhenShown()
    document.addEventListener("visibilitychange", clearWhenShown)
    return () =>
      document.removeEventListener("visibilitychange", clearWhenShown)
  }, [])
}
