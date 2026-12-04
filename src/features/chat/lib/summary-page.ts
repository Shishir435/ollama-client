import { contextSwitchesSaved } from "@/features/chat/hooks/use-chat-context-switch"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"
import { tabReadIssueMessageKey } from "@/lib/tab-read-issue"
import { requestPageContentWithRecovery } from "@/lib/tools/internal/tab-utils"

export interface StagedSummaryPage {
  id: string
  title: string
  url: string
  content: string
}

const excluded = "welcome.prompts.summarize.excluded"
const deviceOff = "chat.context.rows.tabs_blocked"
const restricted = "tabs.read_issue.restricted"
const unreadable = "tabs.read_issue.tab_reload"
const PAGE_READ_TIMEOUT_MS = 30_000

/** Read the same device permission and per-chat override as the Page switch. */
const pageSwitchIssue = async (sessionId: string | null) => {
  await contextSwitchesSaved()
  if (!(await readSetting(TAB_ACCESS_SETTING))) return deviceOff
  const session = chatSessionStore
    .getState()
    .sessions.find((s) => s.id === sessionId)
  if (session?.contextOverrides?.tabs === false)
    return "welcome.prompts.summarize.chat_off"
}

/** Recheck the staged source against the current chat and site policies at send. */
export const summaryPageIssue = async (
  sessionId: string | null,
  url: string
) => {
  const switchIssue = await pageSwitchIssue(sessionId)
  if (switchIssue) return switchIssue
  const access = await classifyTabAccess(url)
  if (access === "excluded") return excluded
  if (access === "restricted") return restricted
}

/** Stage a snapshot for this draft. A later tab navigation cannot replace its text. */
export const stageSummaryPage = async (prompt: string, untitled: string) => {
  if (chatInputStore.getState().pageReadRequest) return
  const request = Symbol()
  const sessionId = chatSessionStore.getState().currentSessionId
  const isCurrent = () =>
    chatInputStore.getState().pageReadRequest === request &&
    chatSessionStore.getState().currentSessionId === sessionId

  chatInputStore.setState({ pageReadRequest: request })
  try {
    const switchIssue = await pageSwitchIssue(sessionId)
    if (!isCurrent()) return
    if (switchIssue) return switchIssue
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true
    })
    if (tab?.id === undefined)
      return isCurrent() ? "tabs.select.no_tabs" : undefined
    if (tab.incognito || !tab.url) return isCurrent() ? restricted : undefined
    const access = await classifyTabAccess(tab.url)
    if (!isCurrent()) return
    if (access === "excluded") return excluded
    if (access === "restricted") return restricted

    const abort = new AbortController()
    let timeout: ReturnType<typeof setTimeout> | undefined
    const response = await Promise.race([
      requestPageContentWithRecovery(tab.id, "read", {
        signal: abort.signal,
        expectedUrl: tab.url
      }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          abort.abort()
          reject(new Error("Page read timed out"))
        }, PAGE_READ_TIMEOUT_MS)
      })
    ]).finally(() => clearTimeout(timeout))
    if (!isCurrent()) return
    if (response?.success === false) {
      if (response.reason === "disabled") return deviceOff
      if (response.reason === "excluded") return excluded
      if (response.issue) return tabReadIssueMessageKey(response.issue)
      if (response.reason !== "empty") return unreadable
    }
    if (!response?.html?.trim() || response.success === false)
      return "welcome.prompts.summarize.empty"

    const liveTab = await browser.tabs.get(tab.id)
    if (!isCurrent()) return
    if (liveTab.url !== tab.url || liveTab.incognito) return unreadable
    const finalIssue = await summaryPageIssue(sessionId, tab.url)
    if (!isCurrent()) return
    if (finalIssue) return finalIssue

    const composer = chatInputStore.getState()
    chatInputStore.setState({
      stagedSummaryPage: {
        id: String(tab.id),
        title: response.title?.trim() || tab.title?.trim() || untitled,
        url: tab.url,
        content: response.html
      },
      input: composer.input.trim() ? composer.input : prompt
    })
    composer.requestFocus()
    return response.issue && tabReadIssueMessageKey(response.issue)
  } catch {
    return isCurrent() ? unreadable : undefined
  } finally {
    if (chatInputStore.getState().pageReadRequest === request)
      chatInputStore.setState({ pageReadRequest: undefined })
  }
}
