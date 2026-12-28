import type {
  ContextSelection,
  PageDocument,
  PageIdentity
} from "@ollama-client/contracts/context"
import { anySignal } from "@/lib/any-signal"
import { browser } from "@/lib/browser-api"
import { logger } from "@/lib/logger"
import { identifyPage, isSamePage } from "@/lib/page-identity"
import { getUsedPages } from "@/lib/repositories/turn-runs"
import {
  classifyTabAccess,
  requestPageContentWithRecovery
} from "@/lib/tools/internal/tab-utils"
import type { BuildRagContextOptions } from "./build-context"
import {
  readChatContextSwitch,
  readStoppedPages
} from "./chat-context-switches"
import { savedLeafId } from "./retrieval-policy"

/** A long chat reads only the latest pages it used. */
const MAX_PAGES = 5
const READ_TIMEOUT_MS = 15_000

type UsedPage = ContextSelection["tabs"][number]

/** Whether the user unticked this page. Choices that cannot be read count as a stop. */
const isStopped = async (
  seen: PageIdentity[],
  sessionId: string
): Promise<boolean> => {
  const stopped = await readStoppedPages(sessionId).catch(() => undefined)
  return (
    !stopped ||
    seen.some((page) => stopped.some((stop) => isSamePage(stop, page)))
  )
}

/**
 * Those whose text may still be sent. Ranking a page takes a while, and the user
 * can untick it or switch pages off meanwhile.
 */
export const pagesStillAllowed = async (
  pages: PageDocument[],
  sessionId: string | undefined
): Promise<PageDocument[]> => {
  if (!sessionId || !(await readChatContextSwitch(sessionId, "tabs"))) return []
  const stopped = await Promise.all(
    pages.map(({ page }) => isStopped(page ? [page] : [], sessionId))
  )
  return pages.filter((_, index) => !stopped[index])
}

/** The same for a page as a receipt recorded it, and as its tab shows it now. */
export const isUsedPageStopped = async (
  used: UsedPage,
  sessionId: string
): Promise<boolean> => {
  const tab = await browser.tabs.get(Number(used.id)).catch(() => undefined)
  const seen = used.page ? [used.page] : []
  if (tab?.url)
    seen.push(await identifyPage(sessionId, { url: tab.url, title: tab.title }))
  return isStopped(seen, sessionId)
}

/**
 * The tab, if it may still be read as a page this chat already used. Having
 * used one page is no permission to read the next one the tab moves to.
 */
const openTab = async (id: string, used: UsedPage[], sessionId: string) => {
  const tab = await browser.tabs.get(Number(id)).catch(() => undefined)
  if (!tab?.url || tab.incognito) return undefined
  const page = await identifyPage(sessionId, { url: tab.url, title: tab.title })
  const same = used.flatMap((earlier) =>
    earlier.page && isSamePage(earlier.page, page) ? [earlier.page] : []
  )
  if (!same.length) return undefined
  if (
    (await classifyTabAccess(tab.url)) !== "ok" ||
    !(await readChatContextSwitch(sessionId, "tabs"))
  )
    return undefined
  if (await isStopped([page, ...same], sessionId)) return undefined
  return { url: tab.url, title: tab.title, page }
}

/** Settles when the read does, the turn stops, or the page takes too long. */
const withinTime = async <T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal
): Promise<T> => {
  const limit = anySignal([
    AbortSignal.timeout(READ_TIMEOUT_MS),
    ...(signal ? [signal] : [])
  ])
  limit.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    limit.addEventListener("abort", () => reject(limit.reason), { once: true })
    read(limit).then(resolve, reject)
  })
}

/** Those pages whose tab still shows them and which the user has not unticked. */
export const pagesStillOpen = async (
  used: UsedPage[],
  sessionId: string,
  signal?: AbortSignal,
  limit = Number.POSITIVE_INFINITY
): Promise<(() => Promise<PageDocument[]>) | undefined> => {
  const byTab = new Map<string, UsedPage[]>()
  for (const page of used)
    byTab.set(page.id, [...(byTab.get(page.id) ?? []), page])
  const open: { id: string; url: string }[] = []
  for (const [id, seen] of byTab) {
    signal?.throwIfAborted()
    if (open.length === limit) break
    const tab = await openTab(id, seen, sessionId)
    if (tab) open.push({ id, url: tab.url })
  }
  if (!open.length) return undefined

  const read = async ({
    id,
    url
  }: (typeof open)[number]): Promise<PageDocument[]> => {
    try {
      const response = await withinTime(
        (limit) =>
          requestPageContentWithRecovery(Number(id), "read", {
            signal: limit,
            expectedUrl: url,
            alreadyScrolled: true
          }),
        signal
      )
      /** The tab can move on while it is read, and then this is another page. */
      const tab = await openTab(id, byTab.get(id) ?? [], sessionId)
      const answeredFrom = response.extractionDebug?.url
      if (
        !tab ||
        (answeredFrom && answeredFrom !== tab.url) ||
        response.success === false ||
        !response.html?.trim()
      )
        return []
      return [
        {
          id,
          title: response.title || tab.title || "Untitled",
          content: response.html,
          page: tab.page
        }
      ]
    } catch (error) {
      signal?.throwIfAborted()
      logger.info("A page used earlier could not be read again", "ChatPages", {
        error
      })
      return []
    }
  }
  return async () => (await Promise.all(open.map(read))).flat()
}

/**
 * Pages used by earlier messages of this chat that can still be read. A
 * replayed turn looks from its own place in the chat, since `messages` ends
 * before the question it answers. None when this message brings its own pages
 * or files, or a knowledge set was chosen: those decide what it is about.
 */
export const findChatPages = async (
  options: BuildRagContextOptions
): Promise<(() => Promise<PageDocument[]>) | undefined> => {
  const policy = options.retrievalPolicy
  const sessionId = policy?.sessionId
  const leafId = savedLeafId(options.messages)
  if (
    !sessionId ||
    leafId === undefined ||
    options.hasTabContext ||
    options.files?.length ||
    policy.knowledgeSetId
  )
    return undefined
  const used = await getUsedPages(sessionId, leafId)
  return pagesStillOpen(
    /** The page now open comes along by itself, and need not come twice. */
    used.filter(({ id }) => id !== options.openPage?.id),
    sessionId,
    options.signal,
    MAX_PAGES
  )
}
