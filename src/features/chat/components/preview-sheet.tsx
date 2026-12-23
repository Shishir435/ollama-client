import type { ReactNode } from "react"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle
} from "@/components/ui/sheet"
import { cn } from "@/lib/class-names"

interface PreviewSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}

export function PreviewSheet({
  open,
  onOpenChange,
  title,
  meta,
  actions,
  children,
  className
}: PreviewSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className={cn(
          "w-[min(42rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] p-0",
          className
        )}>
        <SheetHeader className="min-w-0 shrink-0 border-b border-border px-4 py-3">
          {meta ? (
            <>
              <SheetTitle className="truncate pr-8">{title}</SheetTitle>
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs text-muted-foreground">{meta}</div>
                {actions}
              </div>
            </>
          ) : (
            <div className="flex min-w-0 items-center justify-between gap-2 pr-8">
              <SheetTitle className="min-w-0 flex-1 truncate">
                {title}
              </SheetTitle>
              {actions}
            </div>
          )}
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden scrollbar-none">
          {children}
        </div>
      </SheetContent>
    </Sheet>
  )
}

interface PreviewTextBlockProps {
  text: string
  emptyText: string
  className?: string
}

export function PreviewTextBlock({
  text,
  emptyText,
  className
}: PreviewTextBlockProps) {
  return (
    <pre
      className={cn(
        "whitespace-pre-wrap wrap-break-word p-4 font-sans text-xs leading-relaxed text-muted-foreground",
        className
      )}>
      {text || emptyText}
    </pre>
  )
}
