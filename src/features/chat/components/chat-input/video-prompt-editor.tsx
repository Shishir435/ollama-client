import { Pencil } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import {
  DEFAULT_VIDEO_NOTES_PROMPT,
  readVideoNotesPrompt,
  saveVideoNotesPrompt,
  VIDEO_NOTES_PROMPT_MAX
} from "@/lib/storage/video-notes-prompt"

export function VideoPromptEditor() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open) return
    let active = true
    readVideoNotesPrompt()
      .then((value) => {
        if (active) setDraft(value)
      })
      .catch(() => {
        if (active) setError("media.promptReadError")
      })
    return () => {
      active = false
    }
  }, [open, attempt])

  async function save() {
    if (!draft?.trim() || saving) return
    setSaving(true)
    setError("")
    try {
      await saveVideoNotesPrompt(draft)
      setOpen(false)
    } catch {
      setError("media.promptSaveError")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return
        if (next) {
          setDraft(undefined)
          setError("")
        }
        setOpen(next)
      }}>
      <TooltipActionButton
        label={t("media.editPrompt")}
        icon={<Pencil className="icon-sm" />}
        trigger={
          <DialogTrigger
            render={
              <Button
                variant="outline"
                size="icon"
                aria-label={t("media.editPrompt")}
              />
            }
          />
        }
      />
      <DialogContent className="gap-3" showCloseButton={!saving}>
        <DialogHeader className="pr-5">
          <DialogTitle>{t("media.editPrompt")}</DialogTitle>
          <DialogDescription>{t("media.promptHint")}</DialogDescription>
        </DialogHeader>
        {draft !== undefined ? (
          <Textarea
            aria-label={t("media.editPrompt")}
            className="field-sizing-fixed h-[clamp(9rem,45dvh,22rem)]"
            value={draft}
            maxLength={VIDEO_NOTES_PROMPT_MAX}
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
          />
        ) : !error ? (
          <output>{t("common.loading")}</output>
        ) : null}
        {error && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-status-warning-text">
              {t(error)}
            </p>
            {draft === undefined && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setError("")
                  setAttempt((a) => a + 1)
                }}>
                {t("common.actions.retry")}
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="mr-auto"
            disabled={
              saving ||
              draft === undefined ||
              draft === DEFAULT_VIDEO_NOTES_PROMPT
            }
            onClick={() => setDraft(DEFAULT_VIDEO_NOTES_PROMPT)}>
            {t("settings.shortcuts.reset_to_default")}
          </Button>
          <DialogClose
            render={<Button size="sm" variant="outline" disabled={saving} />}>
            {t("common.cancel")}
          </DialogClose>
          <Button size="sm" onClick={save} disabled={saving || !draft?.trim()}>
            {t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
