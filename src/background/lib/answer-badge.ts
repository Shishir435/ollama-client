import { action } from "@/lib/browser-api"
import { isChatInView } from "@/lib/chat-tab"
import { logger } from "@/lib/logger"

const countAnswer = async (): Promise<void> => {
  try {
    if (!action || (await isChatInView())) return
    const waiting = Number(await action.getBadgeText({})) || 0
    await action.setBadgeText({ text: String(waiting + 1) })
  } catch (error) {
    logger.debug("Answer badge skipped", "AnswerBadge", { error })
  }
}

let counting: Promise<void> = Promise.resolve()

/**
 * Count finished answers on the toolbar icon while no chat is on screen.
 *
 * A turn runs in the background, so closing the panel on a slow local model
 * left nothing to say it was done. The page clears the count when it is shown.
 * One at a time, or two chats that finish together would count as one.
 */
export const showAnswerBadge = (): Promise<void> => {
  counting = counting.then(countAnswer)
  return counting
}
