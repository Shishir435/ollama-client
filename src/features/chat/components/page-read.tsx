import { Eye } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/class-names"
import type { PageRead } from "@/types"
import { CopyButton } from "./copy-button"
import { PreviewSheet, PreviewTextBlock } from "./preview-sheet"

/** Above this, what is missing is captions and buttons. */
const NEARLY_ALL = 95

export const isPartlyRead = (read: PageRead | undefined): read is PageRead =>
  read !== undefined && !read.whole && read.percent < NEARLY_ALL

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
  onChange: (wholePage: boolean) => void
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
        onClick={() => onChange(!read.whole)}>
        {t(read.whole ? "tabs.read.take_main" : "tabs.read.take_whole")}
      </Button>
    </div>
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
  onChange: (wholePage: boolean) => void
}) => {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const partly = isPartlyRead(read)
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
            ? t(pageReadKey(read), { percent: read.percent })
            : t("tabs.select.view_content")
        }
        onClick={() => setOpen(true)}
        icon={
          partly ? (
            <span className="text-2xs tabular-nums">
              {read.article ? t("tabs.read.article_only") : `${read.percent}%`}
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
