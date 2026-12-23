import { FileText, MessagesSquare } from "lucide-react"
import type { CSSProperties } from "react"
import { useSiteIcon } from "@/features/chat/hooks/use-site-icon"
import {
  type AnswerSource,
  sourceMark
} from "@/features/chat/lib/answer-sources"
import { cn } from "@/lib/class-names"

type MarkedSource = Pick<AnswerSource, "kind" | "title" | "url" | "fileId">

/** The site's icon where the browser has one, else its letter. */
const SiteMark = ({
  source,
  className
}: {
  source: MarkedSource
  className: string
}) => {
  const icon = useSiteIcon({
    title: source.title,
    url: source.url,
    /** A page's source is numbered by the tab it was read from. */
    tabId:
      source.kind === "tab" && /^\d+$/.test(source.fileId ?? "")
        ? Number(source.fileId)
        : undefined
  })
  if (icon)
    return (
      <img
        src={icon}
        alt=""
        /** Many icons are dark shapes on nothing, made for a light tab bar. */
        className={cn(className, "bg-[white] object-contain p-px")}
      />
    )
  /** A tab's address is not saved with an answer, so its letter is its title's. */
  const { letter, hue } = sourceMark(
    source.kind === "tab" ? { title: source.title } : source
  )
  return (
    <span
      aria-hidden="true"
      style={{ "--mark-hue": hue } as CSSProperties}
      className={cn(
        className,
        "bg-[oklch(0.55_0.13_var(--mark-hue))] text-[white] dark:bg-[oklch(0.6_0.12_var(--mark-hue))]"
      )}>
      {letter}
    </span>
  )
}

/** Stands for a source at a glance. Showing it contacts no site. */
export const SourceMark = ({
  source,
  className
}: {
  source: MarkedSource
  className?: string
}) => {
  const base = cn(
    "flex size-4 shrink-0 items-center justify-center rounded-full text-micro leading-none font-semibold select-none [&_svg]:size-2.5",
    className
  )
  if (source.kind === "file" || source.kind === "memory") {
    const Icon = source.kind === "file" ? FileText : MessagesSquare
    return (
      <span
        aria-hidden="true"
        className={cn(base, "bg-foreground text-background")}>
        <Icon />
      </span>
    )
  }
  return <SiteMark source={source} className={base} />
}
