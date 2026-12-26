import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { saveContextChoice } from "@/features/chat/hooks/use-chat-context-switch"
import { pageOf } from "@/features/chat/lib/page-documents"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { readTabUrl } from "@/features/tabs/hooks/use-tab-contents"
import { useSelectedTabsStore } from "@/features/tabs/stores/selected-tabs-store"
import { toast } from "@/hooks/use-toast"
import { browser } from "@/lib/browser-api"

/** The page a tab shows now, or the one its text was read from. */
const shownPages = async (sessionId: string, id: string, readFrom?: string) => {
  const live = await browser.tabs.get(Number(id)).catch(() => undefined)
  const pages = await Promise.all(
    [...new Set([readFrom, live?.url])].map((url) => pageOf(sessionId, id, url))
  )
  return pages.filter((page) => page !== undefined)
}

/**
 * Select tabs as the user ticks and unticks them. An untick also stops this
 * chat from reading those pages in later messages, and a tick lifts that.
 * Selections the app changes itself go to the store directly: a closed tab or a
 * new chat is no decision about a page.
 */
export const useTabChoice = () => {
  const { t } = useTranslation()
  return useCallback(
    (next: string[]) => {
      const { selectedTabIds, setSelectedTabIds } =
        useSelectedTabsStore.getState()
      const sessionId = chatSessionStore.getState().currentSessionId
      const save = (ids: string[], stopped: boolean) => {
        /** A chat not started yet has used no page. */
        if (!ids.length || !sessionId) return
        /** Read now: the text goes with the selection. */
        const readFrom = ids.map(readTabUrl)
        void saveContextChoice(
          async () => {
            const pages = await Promise.all(
              ids.map((id, index) =>
                shownPages(sessionId, id, stopped ? readFrom[index] : undefined)
              )
            )
            await chatSessionStore
              .getState()
              .setSessionPagesStopped(sessionId, {
                pages: pages.flat(),
                tabIds: ids,
                stopped
              })
          },
          () =>
            toast({ title: t("settings.write_failed"), variant: "destructive" })
        )
      }
      save(
        selectedTabIds.filter((id) => !next.includes(id)),
        true
      )
      save(
        next.filter((id) => !selectedTabIds.includes(id)),
        false
      )
      setSelectedTabIds(next)
    },
    [t]
  )
}
