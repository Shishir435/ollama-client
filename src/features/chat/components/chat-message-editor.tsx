import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

export interface ChatMessageEditorProps {
  initialContent: string
  onSave: (newContent: string) => void
  onCancel: () => void
  submitLabel?: string
  /**
   * A second way out that keeps the change without acting on it. Present only
   * when the primary action does more than save.
   */
  onSecondary?: (newContent: string) => void
  secondaryLabel?: string
}

export const ChatMessageEditor = ({
  initialContent,
  onSave,
  onCancel,
  submitLabel,
  onSecondary,
  secondaryLabel
}: ChatMessageEditorProps) => {
  const { t } = useTranslation()
  const [content, setContent] = useState(initialContent)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto"
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`
      textareaRef.current.focus()
    }
  }, [])

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    e.target.style.height = "auto"
    e.target.style.height = `${e.target.scrollHeight}px`
    setContent(e.target.value)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    /** An Enter that commits an IME candidate must not save the edit. */
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      onSave(content)
    } else if (e.key === "Escape") {
      onCancel()
    }
  }

  return (
    <div className="flex w-full flex-col gap-2 rounded-message border bg-background p-3 shadow-xs @lg:max-w-chat @lg:p-4">
      <Textarea
        ref={textareaRef}
        /** As in the composer: the browser must not save the text to disk. */
        autoComplete="off"
        value={content}
        onChange={handleInput}
        onKeyDown={handleKeyDown}
        className="min-h-15 resize-none border-0 p-0 shadow-none focus-visible:ring-0"
        aria-label={t("chat.editor.label")}
        placeholder={t("chat.editor.placeholder")}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        {onSecondary && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onSecondary(content)}>
            {secondaryLabel}
          </Button>
        )}
        <Button size="sm" onClick={() => onSave(content)}>
          {submitLabel ?? t("common.save")}
        </Button>
      </div>
    </div>
  )
}
