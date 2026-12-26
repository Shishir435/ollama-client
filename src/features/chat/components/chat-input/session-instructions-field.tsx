import { ChevronDown, ScrollText } from "lucide-react"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { ListRowButton, ListRowTitle } from "@/components/layout"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useChatSessions } from "@/features/sessions/stores/chat-session-store"
import { useSynchronizedDraft } from "@/hooks/use-synchronized-draft"
import { cn } from "@/lib/class-names"

export const SessionInstructionsField = () => {
  const { t } = useTranslation()
  const { currentSessionId, sessions, setSessionSystemPrompt } =
    useChatSessions(false)
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState(false)
  const bodyId = useId()

  const saved =
    sessions.find((s) => s.id === currentSessionId)?.systemPrompt ?? ""

  const [draft, setDraft] = useSynchronizedDraft(
    JSON.stringify([currentSessionId, saved]),
    saved
  )

  if (!currentSessionId) return null

  const hasPrompt = saved.trim().length > 0
  const dirty = draft !== saved

  /**
   * The box is updated before the write, not after it.
   *
   * Nothing this writes may land after the await: the chat can change while a
   * write is in flight, and a draft written back then belongs to a chat that
   * is no longer open — the previous chat's instructions, sitting dirty in
   * the new chat's box, one Save away from being stored there. Which chat is
   * open is known here and unknowable after the await, so the field is
   * settled here and the store's own `saved` value re-syncs it either way.
   */
  const write = async (value: string) => {
    if (saving) return
    const sessionId = currentSessionId
    setDraft(value)
    setSaving(true)
    try {
      await setSessionSystemPrompt(sessionId, value)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section>
      <ListRowButton
        aria-expanded={open}
        aria-controls={bodyId}
        leading={<ScrollText className="icon-sm text-muted-foreground" />}
        trailing={
          <>
            {!open && hasPrompt && (
              <span className="max-w-32 truncate text-muted-foreground">
                {saved}
              </span>
            )}
            <ChevronDown
              className={cn(
                "icon-sm text-muted-foreground transition-transform",
                open && "rotate-180"
              )}
            />
          </>
        }
        onClick={() => setOpen(!open)}>
        <ListRowTitle className="font-normal text-foreground">
          {t("chat.system_prompt.title")}
        </ListRowTitle>
      </ListRowButton>
      {/** Hidden, not removed, so folding it keeps what was typed. */}
      <div id={bodyId} hidden={!open} className="space-y-1.5 px-2.5 pt-1 pb-2">
        <Textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={3}
          aria-label={t("chat.system_prompt.title")}
          placeholder={t("chat.system_prompt.placeholder")}
        />
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-2xs text-muted-foreground">
            {t("chat.system_prompt.description")}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => write("")}
            disabled={saving || (!hasPrompt && draft.trim().length === 0)}>
            {t("chat.system_prompt.clear")}
          </Button>
          <Button
            size="sm"
            disabled={saving || !dirty}
            onClick={() => write(draft)}>
            {t("chat.system_prompt.save")}
          </Button>
        </div>
      </div>
    </section>
  )
}
