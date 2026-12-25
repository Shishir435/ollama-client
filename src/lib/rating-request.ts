import { isEdge, isFirefox, runtime } from "@/lib/browser-api"
import { CHROME_WEB_STORE_ID, EXTERNAL_URLS } from "@/lib/constants/urls"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { isTemporaryChatId } from "@/lib/temporary-chat"

/** Enough answers to know whether the extension is useful. */
export const ANSWERS_BEFORE_RATING_REQUEST = 10

/** Counts one finished answer, on this device only, until the request is due. */
export const countAnswerForRating = async (
  sessionId: string | null
): Promise<void> => {
  if (!sessionId || isTemporaryChatId(sessionId)) return
  const request = await readSetting(SETTINGS.RATING_REQUEST)
  if (request.closed || request.answers >= ANSWERS_BEFORE_RATING_REQUEST) return
  await writeSetting(SETTINGS.RATING_REQUEST, {
    ...request,
    answers: request.answers + 1
  })
}

/** The review page of the store this copy came from. */
export const reviewUrl = (): string => {
  if (isFirefox()) return EXTERNAL_URLS.FIREFOX_REVIEWS
  /** Edge can also install from the Chrome Web Store, which has its own id. */
  if (isEdge() && runtime.id !== CHROME_WEB_STORE_ID)
    return `${EXTERNAL_URLS.EDGE_STORE_ITEM}${runtime.id}`
  return EXTERNAL_URLS.CHROME_REVIEWS
}
