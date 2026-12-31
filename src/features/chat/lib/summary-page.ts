import { isVideoPage } from "@/contents/page-platforms"
import { contextSwitchesSaved } from "@/features/chat/hooks/use-chat-context-switch"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { chatSessionStore } from "@/features/sessions/stores/chat-session-store"
import { browser } from "@/lib/browser-api"
import { classifyTabAccess } from "@/lib/browser-tab-access"
import { queryCurrentPageTab } from "@/lib/current-page"
import { getDisplayErrorMessage } from "@/lib/error-display"
import { rereadOptions } from "@/lib/page-reread"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"
import { tabReadIssueMessageKey, type TabReadIssue } from "@/lib/tab-read-issue"
import { requestPageContentWithRecovery } from "@/lib/tools/internal/tab-utils"
import type { PageRead, PageReread } from "@/types"

export interface StagedSummaryPage {
  id: string
  title: string
  url: string
  content: string
  /** How much of the page `content` covers. */
  read?: PageRead
  /** When the page was read, in epoch milliseconds. */
  capturedAt?: number
}

export interface SummaryPageFeedback {
  messageKey: string
  recovery?: "retry" | "settings" | "context"
}

const excluded = "welcome.prompts.summarize.excluded"
const deviceOff = "chat.context.rows.tabs_blocked"
const chatOff = "welcome.prompts.summarize.chat_off"
const restricted = "tabs.read_issue.restricted"
const unreadable = "tabs.read_issue.tab_reload"
const PAGE_READ_TIMEOUT_MS = 30_000
const RETRYABLE_READ_ISSUES = new Set<TabReadIssue>([
  "tab_reload",
  "pdf_timeout",
  "pdf_unreachable",
  "transcript_failed"
])

/** Browser injection refusals can also come from site permissions or browser policy. */
const BROWSER_ACCESS_DENIED =
  /missing host permission|cannot access contents of|cannot access a chrome(?:-extension)?:\/\/ url|cannot be scripted/i

/** Settles within the time limit, even when the page itself never answers. */
const readWithinLimit = async (
  tabId: number,
  options: NonNullable<Parameters<typeof requestPageContentWithRecovery>[2]>
) => {
  const abort = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    requestPageContentWithRecovery(tabId, "read", {
      ...options,
      signal: abort.signal
    }),
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        abort.abort()
        reject(new Error("Page read timed out"))
      }, PAGE_READ_TIMEOUT_MS)
    })
  ]).finally(() => clearTimeout(timeout))
}

/** Read the same device permission and per-chat override as the Page switch. */
const pageSwitchIssue = async (sessionId: string | null) => {
  await contextSwitchesSaved()
  if (!(await readSetting(TAB_ACCESS_SETTING))) return deviceOff
  const session = chatSessionStore
    .getState()
    .sessions.find((s) => s.id === sessionId)
  if (session?.contextOverrides?.tabs === false) return chatOff
}

const policyRecovery = (issue: string) =>
  issue === deviceOff ? "settings" : issue === chatOff ? "context" : undefined

/** Refresh after an access change settles, including a rolled-back write. */
export const recheckSummaryPageFeedback = async (
  feedback: SummaryPageFeedback
) => {
  const sessionId = chatSessionStore.getState().currentSessionId
  const issue = await pageSwitchIssue(sessionId).catch(
    () => feedback.messageKey
  )
  if (
    issue !== feedback.messageKey &&
    chatSessionStore.getState().currentSessionId === sessionId &&
    chatInputStore.getState().summaryPageFeedback === feedback
  ) {
    chatInputStore.setState({
      summaryPageFeedback: issue
        ? { messageKey: issue, recovery: policyRecovery(issue) }
        : undefined
    })
  }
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

  const report = (
    messageKey: string,
    recovery?: SummaryPageFeedback["recovery"]
  ) => {
    if (isCurrent())
      chatInputStore.setState({ summaryPageFeedback: { messageKey, recovery } })
  }
  const reportPolicyIssue = (issue: string) =>
    report(issue, policyRecovery(issue))
  const reportReadIssue = (issue: TabReadIssue) =>
    report(
      tabReadIssueMessageKey(issue),
      RETRYABLE_READ_ISSUES.has(issue) ? "retry" : undefined
    )

  chatInputStore.setState({
    pageReadRequest: request,
    readingVideo: false,
    summaryPageFeedback: undefined
  })
  try {
    const switchIssue = await pageSwitchIssue(sessionId)
    if (!isCurrent()) return
    if (switchIssue) return reportPolicyIssue(switchIssue)
    const tab = await queryCurrentPageTab()
    if (!isCurrent()) return
    if (tab?.id === undefined) return report("tabs.select.no_tabs")
    if (tab.incognito || !tab.url) return report(restricted)
    const access = await classifyTabAccess(tab.url)
    if (!isCurrent()) return
    if (access === "excluded") return report(excluded)
    if (access === "restricted") return report(restricted)
    chatInputStore.setState({ readingVideo: isVideoPage(tab.url) })

    const response = await readWithinLimit(tab.id, { expectedUrl: tab.url })
    if (!isCurrent()) return
    if (response?.success === false) {
      if (response.reason === "disabled") return reportPolicyIssue(deviceOff)
      if (response.reason === "excluded") return report(excluded)
      if (response.issue) return reportReadIssue(response.issue)
      if (response.reason !== "empty") return report(unreadable, "retry")
    }
    if (!response?.html?.trim() || response.success === false)
      return report("welcome.prompts.summarize.empty")

    const liveTab = await browser.tabs.get(tab.id)
    if (!isCurrent()) return
    if (liveTab.incognito) return report(restricted)
    if (liveTab.url !== tab.url) return report(unreadable, "retry")
    const finalIssue = await summaryPageIssue(sessionId, tab.url)
    if (!isCurrent()) return
    if (finalIssue) return reportPolicyIssue(finalIssue)

    const composer = chatInputStore.getState()
    chatInputStore.setState({
      stagedSummaryPage: {
        id: String(tab.id),
        title: response.title?.trim() || tab.title?.trim() || untitled,
        url: tab.url,
        content: response.html,
        read: response.read,
        capturedAt: response.extractionDebug?.capturedAt ?? Date.now()
      },
      input: composer.input.trim() ? composer.input : prompt
    })
    composer.requestFocus()
    if (response.issue) reportReadIssue(response.issue)
  } catch (error) {
    if (BROWSER_ACCESS_DENIED.test(getDisplayErrorMessage(error)))
      report(restricted)
    else report(unreadable, "retry")
  } finally {
    if (chatInputStore.getState().pageReadRequest === request)
      chatInputStore.setState({ pageReadRequest: undefined })
  }
}

/**
 * Read the staged page again: all of it, its main text only, or further down. The
 * text already staged stays when that fails. A send waits for the new text.
 */
export const rereadSummaryPage = async (how: PageReread) => {
  const { stagedSummaryPage: page, pageReadRequest } = chatInputStore.getState()
  if (!page || pageReadRequest) return
  const request = Symbol()
  const sessionId = chatSessionStore.getState().currentSessionId
  const isCurrent = () => {
    const state = chatInputStore.getState()
    return state.pageReadRequest === request && state.stagedSummaryPage === page
  }
  const report = (messageKey: string, recovery?: "settings" | "context") =>
    chatInputStore.setState({ summaryPageFeedback: { messageKey, recovery } })

  chatInputStore.setState({
    pageReadRequest: request,
    readingVideo: false,
    summaryPageFeedback: undefined
  })
  try {
    const issue = await summaryPageIssue(sessionId, page.url)
    if (!isCurrent()) return
    if (issue) return report(issue, policyRecovery(issue))
    const tabId = Number(page.id)
    const response = await readWithinLimit(tabId, {
      expectedUrl: page.url,
      ...rereadOptions(how)
    })
    if (!isCurrent()) return
    if (response.success === false || !response.html?.trim())
      return report(unreadable)

    /** The tab may have moved on, or access gone, while the page was read. */
    const liveTab = await browser.tabs.get(tabId)
    if (!isCurrent()) return
    if (liveTab.incognito || liveTab.url !== page.url) return report(unreadable)
    const finalIssue = await summaryPageIssue(sessionId, page.url)
    if (!isCurrent()) return
    if (finalIssue) return report(finalIssue, policyRecovery(finalIssue))

    chatInputStore.setState({
      stagedSummaryPage: {
        ...page,
        content: response.html,
        read: response.read,
        capturedAt: response.extractionDebug?.capturedAt ?? Date.now()
      }
    })
  } catch {
    if (isCurrent()) report(unreadable)
  } finally {
    if (chatInputStore.getState().pageReadRequest === request)
      chatInputStore.setState({ pageReadRequest: undefined })
  }
}
