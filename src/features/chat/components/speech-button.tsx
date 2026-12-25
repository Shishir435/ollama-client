import { Square, Volume2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { useSpeechSynthesis } from "@/features/chat/hooks/use-speech-synthesis"
import { chatIconBtnCls } from "@/features/chat/lib/chat-styles"

export interface SpeakButtonProps {
  text: string
}

export const SpeechButton = ({ text }: SpeakButtonProps) => {
  const { t } = useTranslation()
  const { speakingText, toggle, isLoadingVoices, voices } = useSpeechSynthesis()
  const speaking = speakingText === text
  const unavailable = isLoadingVoices || voices.length === 0

  if (!text.trim()) return null

  const getLabel = () => {
    if (isLoadingVoices) return t("chat.speech.loading_voices")
    if (voices.length === 0) return t("chat.voice_selector.no_voices_available")
    if (speaking) return t("chat.speech.stop_speaking")
    return t("chat.speech.speak_message")
  }

  return (
    <TooltipActionButton
      size="icon"
      variant="ghost"
      className={chatIconBtnCls}
      label={getLabel()}
      title={getLabel()}
      onClick={() => !unavailable && toggle(text)}
      disabled={unavailable}
      type="button"
      icon={
        speaking ? (
          <Square className="icon-xs fill-current text-destructive" />
        ) : (
          <Volume2 className="icon-xs" />
        )
      }
    />
  )
}
