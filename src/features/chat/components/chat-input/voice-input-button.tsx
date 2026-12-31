import { Loader2, Mic } from "lucide-react"
import { useCallback, useRef } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { useSpeechRecognition } from "@/features/chat/hooks/use-speech-recognition"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { useToast } from "@/hooks/use-toast"
import { browser } from "@/lib/browser-api"
import { cn } from "@/lib/class-names"
import { logger } from "@/lib/logger"

export interface VoiceInputButtonProps {
  disabled?: boolean
}

const joinDictation = (base: string, spoken: string): string => {
  if (!spoken) return base
  return base.trim() ? `${base.trimEnd()} ${spoken}` : spoken
}

/**
 * Composer mic button, in the composer's toolbar beside Send so the live
 * transcript stays visible: chat-app-style dictation via the Web Speech API.
 * While listening, interim results stream into the input live; the session
 * ends on mic toggle, a keypress, or a silence pause (see the hook). Renders
 * nothing where recognition can't work (Firefox, Brave).
 */
export const VoiceInputButton = ({ disabled }: VoiceInputButtonProps) => {
  const { t } = useTranslation()
  const { toast } = useToast()
  // Composer text as it was when dictation started; spoken text is appended
  // to this snapshot on every live update rather than to the moving input.
  const baseInputRef = useRef("")
  const draftSessionRef = useRef<string | null>(null)
  /** What dictation last left in the composer. */
  const writtenRef = useRef("")

  /**
   * Speech is recognised a moment after it is said. Text that was sent or
   * edited meanwhile is the user's again, so nothing is written over it.
   */
  const writeTranscript = useCallback((spoken: string) => {
    const { draftSessionId, input, setInput } = chatInputStore.getState()
    if (
      draftSessionRef.current !== draftSessionId ||
      writtenRef.current !== input
    )
      return
    writtenRef.current = joinDictation(baseInputRef.current, spoken)
    setInput(writtenRef.current)
  }, [])

  const handleLiveTranscript = useCallback(
    (finalText: string, interimText: string) =>
      writeTranscript([finalText, interimText].filter(Boolean).join(" ")),
    [writeTranscript]
  )

  const handleError = useCallback(
    (code: string) => {
      const blocked = code === "not-allowed" || code === "service-not-allowed"
      if (blocked) {
        // The sidepanel can't reliably show the mic permission prompt — open
        // the dedicated handshake page in a tab, where the prompt always
        // shows and the grant covers the whole extension origin.
        browser.tabs
          .create({ url: browser.runtime.getURL("/mic-permission.html") })
          .catch((error: unknown) => {
            logger.error(
              "Failed to open mic permission page",
              "VoiceInputButton",
              { error }
            )
            toast({
              variant: "destructive",
              title: t("chat.voice_input.mic_blocked_title"),
              description: t("chat.voice_input.mic_blocked_description")
            })
          })
        return
      }
      toast({
        variant: "destructive",
        title: t("chat.voice_input.error_title"),
        description: t("chat.voice_input.error_description", { code })
      })
    },
    [t, toast]
  )

  const handleNotice = useCallback(
    (code: string) => {
      if (code === "local-model-downloading") {
        toast({
          title: t("chat.voice_input.local_downloading_title"),
          description: t("chat.voice_input.local_downloading_description")
        })
      }
    },
    [t, toast]
  )

  const { supported, listening, preparing, toggle } = useSpeechRecognition({
    onLiveTranscript: handleLiveTranscript,
    /** Drops any dangling interim hypothesis; keeps only committed speech. */
    onFinalTranscript: writeTranscript,
    onError: handleError,
    onNotice: handleNotice
  })

  if (!supported) return null

  const label = preparing
    ? t("chat.voice_input.preparing")
    : listening
      ? t("chat.voice_input.stop")
      : t("chat.voice_input.start")

  const handleClick = () => {
    if (!listening) {
      const { input, draftSessionId } = chatInputStore.getState()
      baseInputRef.current = input
      writtenRef.current = input
      draftSessionRef.current = draftSessionId
    }
    toggle()
  }

  return (
    <TooltipActionButton
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        "shrink-0 rounded-control text-muted-foreground hover:bg-state-hover hover:text-foreground",
        listening &&
          "bg-tint-danger text-destructive hover:bg-tint-danger-hover hover:text-destructive"
      )}
      onClick={handleClick}
      disabled={disabled || preparing}
      label={label}
      aria-pressed={listening}
      icon={
        preparing ? (
          // The download API exposes no percent — indeterminate spinner;
          // dictation starts automatically when the model is ready.
          <Loader2 className="icon-sm animate-spin" aria-hidden="true" />
        ) : listening ? (
          <span className="relative flex items-center justify-center">
            <span
              aria-hidden="true"
              className="absolute inline-flex size-full animate-ping rounded-full bg-tint-danger"
            />
            <Mic className="icon-sm relative" aria-hidden="true" />
          </span>
        ) : (
          <Mic className="icon-sm" aria-hidden="true" />
        )
      }
    />
  )
}
