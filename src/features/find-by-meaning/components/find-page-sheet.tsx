import { ChevronDown, ChevronUp } from "lucide-react"
import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle
} from "@/components/ui/sheet"
import { openSettingsFocus } from "@/features/settings/open-settings-focus"
import { cn } from "@/lib/class-names"
import { tokenizeForSearch } from "@/lib/embeddings/keyword-index"
import { type TabReadIssue, tabReadIssueMessageKey } from "@/lib/tab-read-issue"
import { formatTranscriptTimestamp } from "@/lib/transcripts/shared"
import { type FindState, PageFind } from "../page-find"
import type { FindMatch } from "../rank-passages"

/** Say why, in the words other page features use where there are any. */
const PAGE_MESSAGES = {
  opening: "find_page.opening",
  empty: "welcome.prompts.summarize.empty",
  off: "find_page.off",
  private: "find_page.private",
  excluded: "welcome.prompts.summarize.excluded",
  restricted: "find_page.restricted",
  failed: "find_page.failed"
} as const

const pageMessage = (page: Exclude<FindState["page"], "ready">): string =>
  page in PAGE_MESSAGES
    ? PAGE_MESSAGES[page as keyof typeof PAGE_MESSAGES]
    : tabReadIssueMessageKey(page as TabReadIssue)

const EXCERPT_LEAD = 60

/** A long passage starts near the first word it shares with the search. */
const excerpt = ({ item, worded }: FindMatch, query: string): string => {
  if (!worded) return item.embedText
  const text = item.embedText.toLowerCase()
  const at = Math.min(
    ...tokenizeForSearch(query)
      .filter((word) => word.length > 3)
      .map((word) => text.indexOf(word.toLowerCase()))
      .filter((index) => index >= 0)
  )
  if (!Number.isFinite(at) || at <= EXCERPT_LEAD * 2) return item.embedText
  const start = item.embedText.indexOf(" ", at - EXCERPT_LEAD) + 1
  return `…${item.embedText.slice(start)}`
}

/** A click beside the search box leaves the caret in it. */
const keepFocus = (event: MouseEvent) => event.preventDefault()

const Result = ({
  match,
  query,
  isCurrent,
  onChoose
}: {
  match: FindMatch
  query: string
  isCurrent: boolean
  onChoose: () => void
}) => {
  const { t } = useTranslation()
  const { place } = match.item
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (isCurrent) ref.current?.scrollIntoView?.({ block: "nearest" })
  }, [isCurrent])
  return (
    <li>
      <button
        ref={ref}
        type="button"
        aria-current={isCurrent}
        onMouseDown={keepFocus}
        onClick={onChoose}
        className={cn(
          "block w-full min-w-0 rounded-control border border-border px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus",
          isCurrent ? "border-ring bg-tint-accent" : "hover:bg-state-hover"
        )}>
        <span className="flex min-w-0 items-baseline justify-between gap-2 text-micro text-muted-foreground">
          <span className="truncate">
            {!place
              ? match.item.heading
              : "page" in place
                ? t("find_page.pdf_page", { page: place.page })
                : formatTranscriptTimestamp(place.seconds * 1000)}
          </span>
          <span className="shrink-0">
            {t(
              match.worded ? "find_page.same_words" : "find_page.same_meaning"
            )}
          </span>
        </span>
        <span className="mt-0.5 line-clamp-3 text-xs text-foreground wrap-anywhere">
          {excerpt(match, query)}
        </span>
      </button>
    </li>
  )
}

/** What the search found, once it has settled; progress is not announced. */
const Outcome = ({ state }: { state: FindState }) => {
  const { t } = useTranslation()
  const { matches, current, done, wordsOnly, read, total } = state
  return (
    <div className="flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <output aria-live="polite">
        {matches.length > 0
          ? t("find_page.position", {
              current: current + 1,
              total: matches.length
            })
          : done
            ? t(wordsOnly ? "find_page.no_words" : "find_page.nothing")
            : null}
      </output>
      {!done && total > 0 && (
        <span>{t("find_page.reading", { read, total })}</span>
      )}
      {done && matches.length > 1 && (
        <span className="ml-auto">{t("find_page.move_hint")}</span>
      )}
    </div>
  )
}

export const FindPageSheet = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation()
  const [find] = useState(() => new PageFind())
  const state = useSyncExternalStore(find.subscribe, find.getState)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    find.start()
    return () => find.stop()
  }, [find])

  const { page, query, matches, current, wordsOnly, cutAt } = state
  const searching = page === "ready" && query.trim() !== ""
  /** Enter belongs to the box; on a button it presses that button. */
  const onEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return
    event.preventDefault()
    find.step(event.shiftKey ? -1 : 1)
  }
  /** The arrows and typing work wherever the focus is in the panel. */
  const onKeyDown = (event: KeyboardEvent) => {
    const { key, altKey, ctrlKey, metaKey, shiftKey } = event
    if (event.nativeEvent.isComposing || altKey || ctrlKey || metaKey) return
    const by = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : undefined
    if (by && !shiftKey) {
      event.preventDefault()
      find.step(by)
    } else if (by || key.length > 1 || key === " ") return
    inputRef.current?.focus()
  }

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}>
      <SheetContent
        initialFocus={inputRef}
        onKeyDown={onKeyDown}
        closeButtonClassName="top-2 right-2"
        className="data-[side=right]:w-full data-[side=right]:border-l-0 data-[side=right]:sm:max-w-none">
        <SheetHeader className="shrink-0 border-b border-border px-3 py-3">
          <SheetTitle className="truncate pr-8">
            {t("find_page.title")}
          </SheetTitle>
        </SheetHeader>
        <div className="shrink-0 space-y-2 px-3 pt-3">
          <div className="flex items-center gap-1">
            <Input
              ref={inputRef}
              type="text"
              value={query}
              aria-label={t("find_page.placeholder")}
              placeholder={t("find_page.placeholder")}
              autoComplete="off"
              onChange={(event) => find.setQuery(event.target.value)}
              onKeyDown={onEnter}
            />
            <TooltipActionButton
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0"
              disabled={matches.length < 2}
              label={t("find_page.previous")}
              icon={<ChevronUp className="icon-xs" />}
              onMouseDown={keepFocus}
              onClick={() => find.step(-1)}
            />
            <TooltipActionButton
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0"
              disabled={matches.length < 2}
              label={t("find_page.next")}
              icon={<ChevronDown className="icon-xs" />}
              onMouseDown={keepFocus}
              onClick={() => find.step(1)}
            />
          </div>
          {searching && <Outcome state={state} />}
          {searching && cutAt && (
            <p className="text-xs text-muted-foreground">
              {t("find_page.pdf_cut", cutAt)}
            </p>
          )}
          {searching && wordsOnly && (
            <p className="text-xs text-muted-foreground">
              {t(`find_page.words_only_${wordsOnly}`)}
            </p>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {page !== "ready" ? (
            <div className="space-y-2">
              <output className="block text-xs text-muted-foreground">
                {t(pageMessage(page))}
              </output>
              {page === "off" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void openSettingsFocus("browser-tab-access")}>
                  {t("settings.shortcuts.open_settings")}
                </Button>
              )}
            </div>
          ) : searching ? (
            <ul className="space-y-1.5">
              {matches.map((match, index) => (
                <Result
                  key={match.item.key}
                  match={match}
                  query={query}
                  isCurrent={index === current}
                  onChoose={() => find.choose(index)}
                />
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("find_page.intro")}
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
