import { Loader2, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { FileProcessingState } from "@/lib/file-processors/types"

/**
 * Files still being read, shown where the user is about to press Enter. A
 * file only reaches the Context sheet once it is ready, so without these a
 * dropped PDF was invisible until then and a quick send went out without it.
 */
export function PendingFileChips({
  states,
  onRemove
}: {
  states: FileProcessingState[]
  onRemove: (file: File) => void
}) {
  const { t } = useTranslation()
  if (states.length === 0) return null

  return (
    <ul
      aria-label={t("chat.input.pending_files_label")}
      className="flex flex-wrap gap-1 px-3 pt-2">
      {states.map((state) => {
        const status = t(`file_upload.preview.status.${state.status}`)
        return (
          <li
            key={`${state.file.name}:${state.file.lastModified}:${state.file.size}`}
            aria-label={t("file_upload.preview.aria_label", {
              name: state.file.name,
              status
            })}
            className="flex max-w-full items-center gap-1 rounded-control border border-border bg-surface-sunken py-0.5 pl-1.5 pr-0.5 text-xs text-muted-foreground">
            <Loader2 aria-hidden className="icon-xs shrink-0 animate-spin" />
            <span className="min-w-0 truncate">{state.file.name}</span>
            <button
              type="button"
              className="shrink-0 rounded-control p-0.5 hover:bg-state-hover hover:text-foreground"
              aria-label={t("file_upload.preview.remove_aria_label")}
              title={t("file_upload.preview.remove_aria_label")}
              onClick={() => onRemove(state.file)}>
              <X aria-hidden className="icon-xs" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
