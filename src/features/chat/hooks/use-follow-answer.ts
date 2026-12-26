import { type KeyboardEvent, useCallback, useEffect, useRef } from "react"

const KEYS_UP = ["ArrowUp", "PageUp", "Home"]
const KEYS_DOWN = ["ArrowDown", "PageDown", "End"]
/** The buttons under a finished answer make it taller once more. */
const SETTLE_MS = 300

/**
 * Keep the end of the chat in view while an answer is written, until the user
 * scrolls up.
 *
 * Virtuoso's `followOutput` cannot be used for this. It scrolls through
 * `scrollToIndex`, which starts over whenever a row changes size, so during an
 * answer it goes on for as long as text arrives and drags a user who scrolled
 * up back to the end.
 */
export const useFollowAnswer = ({
  busy,
  questionId,
  detached
}: {
  busy: boolean
  /** The latest question. A new one brings its answer into view from anywhere. */
  questionId: number | string | undefined
  /** The user is reading further up. */
  detached: boolean
}) => {
  const scroller = useRef<HTMLElement | null>(null)
  const following = useRef(false)
  const atBottom = useRef(true)
  const answering = useRef(busy)
  const followedQuestion = useRef(questionId)

  const follow = useCallback(() => {
    if (following.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight
  }, [])

  const wasBusy = useRef(false)
  useEffect(() => {
    answering.current = busy
    if (!busy) {
      wasBusy.current = false
      const settled = setTimeout(() => {
        following.current = false
      }, SETTLE_MS)
      return () => clearTimeout(settled)
    }
    const asked = followedQuestion.current !== questionId
    followedQuestion.current = questionId
    if (asked || (!wasBusy.current && !detached)) {
      following.current = true
      follow()
    }
    wasBusy.current = true
  }, [busy, questionId, detached, follow])

  const userScrolled = (up: boolean) => {
    if (up) {
      /** With nothing above, the user went nowhere. */
      if (scroller.current?.scrollTop) following.current = false
    } else if (atBottom.current) following.current = answering.current
  }

  return {
    /** Whether the list moves by itself, so leaving the end is not the user's doing. */
    isFollowing: useCallback(() => following.current, []),
    onAtBottomChange: useCallback((bottom: boolean) => {
      atBottom.current = bottom
      if (bottom && answering.current) following.current = true
    }, []),
    /** Leave the view where it is about to go, such as to a search result. */
    pause: useCallback(() => {
      following.current = false
    }, []),
    /** Go to the end and stay there while an answer is written. */
    resume: () => {
      following.current = answering.current
      follow()
    },
    listProps: {
      scrollerRef: useCallback((element: HTMLElement | Window | null) => {
        scroller.current = element instanceof HTMLElement ? element : null
      }, []),
      totalListHeightChanged: follow,
      onWheel: ({ deltaY }: { deltaY: number }) => {
        if (deltaY !== 0) userScrolled(deltaY < 0)
      },
      onTouchMove: () => userScrolled(true),
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return
        if (KEYS_UP.includes(event.key)) userScrolled(true)
        else if (KEYS_DOWN.includes(event.key)) userScrolled(false)
      }
    }
  }
}
