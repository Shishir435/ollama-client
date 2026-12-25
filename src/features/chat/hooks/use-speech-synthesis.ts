import { useCallback, useEffect } from "react"
import { useSpeechSettings } from "@/features/chat/hooks/use-speech-settings"
import { useVoices } from "@/features/chat/hooks/use-voice"
import { useSpeechStore } from "@/features/chat/stores/speech-store"
import { browser } from "@/lib/browser-api"
import { markdownToSpeechText } from "@/lib/text-utils"

/** Goes up on every start and stop, so a start still being prepared can tell it was replaced. */
let latestRequest = 0

const stopSpeech = () => {
  latestRequest++
  window.speechSynthesis.cancel()
  useSpeechStore.getState().setSpeakingText(null)
}

/**
 * Stops reading aloud when the chat changes or closes. This belongs to the chat
 * and not to a message: the list unmounts a message as soon as it scrolls away.
 */
export const useStopSpeechOnChatChange = (sessionId: string | null) => {
  useEffect(() => stopSpeech, [sessionId])
}

const primaryLanguage = (tag: string) => tag.split(/[-_]/)[0].toLowerCase()

/** The language of the text, or nothing when the browser is not sure. */
const detectLanguage = async (text: string): Promise<string | undefined> => {
  try {
    const { isReliable, languages } = await browser.i18n.detectLanguage(text)
    const detected = isReliable ? languages[0]?.language : undefined
    return detected && detected !== "und"
      ? primaryLanguage(detected)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * The chosen voice, unless the text is in a language it does not speak. Only a
 * voice on this device takes its place: an online one would send the text away.
 */
const pickVoice = (
  voices: SpeechSynthesisVoice[],
  voiceURI: string,
  language: string | undefined
): SpeechSynthesisVoice | undefined => {
  const chosen = voices.find((voice) => voice.voiceURI === voiceURI)
  const usual = chosen?.lang || navigator.language
  if (!language || primaryLanguage(usual) === language) return chosen
  return (
    voices.find(
      (voice) => voice.localService && primaryLanguage(voice.lang) === language
    ) ?? chosen
  )
}

export const useSpeechSynthesis = () => {
  const { speakingText, setSpeakingText } = useSpeechStore()
  const { voices, isLoading: isLoadingVoices } = useVoices()
  const { rate, pitch, voiceURI } = useSpeechSettings()

  const speak = useCallback(
    async (markdownText: string) => {
      if (!markdownText || speakingText || isLoadingVoices) return

      const request = ++latestRequest
      const cleanText = markdownToSpeechText(markdownText)
      const language = await detectLanguage(cleanText)
      if (request !== latestRequest) return

      if (window.speechSynthesis.speaking) {
        window.speechSynthesis.cancel()
      }

      const utterance = new SpeechSynthesisUtterance(cleanText)
      utterance.rate = rate
      utterance.pitch = pitch

      const voice = pickVoice(voices, voiceURI, language)
      utterance.lang = voice?.lang || navigator.language
      if (voice) utterance.voice = voice

      utterance.onstart = () => setSpeakingText(markdownText)
      utterance.onend = () => setSpeakingText(null)
      utterance.onerror = () => setSpeakingText(null)

      window.speechSynthesis.speak(utterance)
    },
    [
      speakingText,
      rate,
      pitch,
      voiceURI,
      voices,
      isLoadingVoices,
      setSpeakingText
    ]
  )

  const stop = useCallback(() => {
    if (window.speechSynthesis.speaking) stopSpeech()
  }, [])

  const toggle = useCallback(
    (text: string) => {
      if (speakingText === text) {
        stop()
      } else {
        void speak(text)
      }
    },
    [speakingText, speak, stop]
  )

  return { speakingText, speak, stop, toggle, isLoadingVoices, voices }
}
