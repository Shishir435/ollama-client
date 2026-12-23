import { FileText, MessagesSquare } from "lucide-react"
import type { CSSProperties } from "react"
import {
  type AnswerSource,
  sourceMark
} from "@/features/chat/lib/answer-sources"
import { cn } from "@/lib/class-names"

/** Stands for a source at a glance. Drawn here, so showing it contacts no site. */
export const SourceMark = ({
  source,
  className
}: {
  source: Pick<AnswerSource, "kind" | "title" | "url">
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
  const { letter, hue } = sourceMark(source)
  return (
    <span
      aria-hidden="true"
      style={{ "--mark-hue": hue } as CSSProperties}
      className={cn(
        base,
        "bg-[oklch(0.55_0.13_var(--mark-hue))] text-[white] dark:bg-[oklch(0.6_0.12_var(--mark-hue))]"
      )}>
      {letter}
    </span>
  )
}
