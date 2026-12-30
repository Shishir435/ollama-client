import { Eye } from "lucide-react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@/components/ui/tooltip"
import { cn } from "@/lib/class-names"
import { longPageLength } from "@/lib/page-summary/page-length"
import type { PageRead, PageReread } from "@/types"
import { CopyButton } from "./copy-button"
import { PreviewSheet, PreviewTextBlock } from "./preview-sheet"

/** Above this, what is missing is captions and buttons. */
const NEARLY_ALL = 95

export const isPartlyRead = (read: PageRead): boolean =>
  !read.whole && read.percent < NEARLY_ALL

/** The share alone would make a complete article look cut short. */
export const pageReadKey = (read: PageRead) =>
  read.whole
    ? "tabs.read.whole"
    : read.article
      ? "tabs.read.article"
      : "tabs.read.main"

/** Says how much of a page was read, with the way to the rest of it. */
export const PageReadNote = ({
  read,
  busy = false,
  onChange
}: {
  read: PageRead
  busy?: boolean
  onChange: (how: PageReread) => void
}) => {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <output>{t(pageReadKey(read), { percent: read.percent })}</output>
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-xs"
        disabled={busy}
        onClick={() => onChange(read.whole ? "main" : "whole")}>
        {t(read.whole ? "tabs.read.take_main" : "tabs.read.take_whole")}
      </Button>
      {read.more && (
        <>
          <output>{t("tabs.read.goes_on")}</output>
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 text-xs"
            disabled={busy}
            onClick={() => onChange("further")}>
            {t("tabs.read.keep_reading")}
          </Button>
        </>
      )}
    </div>
  )
}

/** How long a long page is, and what becomes of it. Nothing for others. */
export const PageLengthNote = ({ text }: { text: string }) => {
  const { t, i18n } = useTranslation()
  const length = useMemo(() => longPageLength(text), [text])
  if (!length) return null
  const { minutes, words } = length
  const label =
    minutes === undefined
      ? t("tabs.read.words", {
          number: Number(words.toPrecision(2)).toLocaleString(i18n.language)
        })
      : t("tabs.read.minutes", { count: minutes })
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            className="shrink-0 rounded-control px-1 text-2xs whitespace-nowrap tabular-nums"
          />
        }>
        {label}
      </TooltipTrigger>
      <TooltipContent>{t("tabs.read.long_page")}</TooltipContent>
    </Tooltip>
  )
}

/** Opens the text that will be sent. Says so when part was left out. */
export const PageReadButton = ({
  title,
  text,
  read,
  busy,
  onChange
}: {
  title: string
  text: string
  read?: PageRead
  busy?: boolean
  onChange: (how: PageReread) => void
}) => {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const partly = read && isPartlyRead(read) ? read : undefined
  return (
    <>
      <TooltipActionButton
        variant="ghost"
        size="icon-sm"
        type="button"
        className={cn(
          "h-6 shrink-0 rounded-control text-muted-foreground hover:text-foreground",
          partly ? "w-auto px-1" : "w-6"
        )}
        label={t("tabs.select.view_content_named", { title })}
        tooltip={
          partly
            ? t(pageReadKey(partly), { percent: partly.percent })
            : t(read?.more ? "tabs.read.goes_on" : "tabs.select.view_content")
        }
        onClick={() => setOpen(true)}
        icon={
          partly ? (
            <span className="text-2xs tabular-nums">
              {partly.article
                ? t("tabs.read.article_only")
                : `${partly.percent}%`}
            </span>
          ) : (
            <Eye className="icon-xs" />
          )
        }
      />
      {open && (
        <PreviewSheet
          open
          onOpenChange={setOpen}
          title={title}
          meta={
            read ? (
              <PageReadNote read={read} busy={busy} onChange={onChange} />
            ) : (
              t("tabs.inspector.chars", { count: text.length })
            )
          }
          actions={<CopyButton text={text} />}>
          <PreviewTextBlock
            text={text}
            emptyText={t("tabs.inspector.no_content")}
          />
        </PreviewSheet>
      )}
    </>
  )
}
