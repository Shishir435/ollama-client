import { useEffect, useRef, useState } from "react"

/** Some systems have no voices at all, and then nothing ever reports them loaded. */
const NO_VOICES_AFTER_MS = 2_000

export const useVoices = () => {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const voicesLoadedRef = useRef(false)
  const timeoutRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    const loadVoices = () => {
      const availableVoices = window.speechSynthesis.getVoices()

      if (availableVoices.length > 0) {
        setVoices((prevVoices) => {
          const currentVoiceURIs = prevVoices
            .map((v) => v.voiceURI)
            .sort()
            .join(",")
          const newVoiceURIs = availableVoices
            .map((v) => v.voiceURI)
            .sort()
            .join(",")

          if (currentVoiceURIs !== newVoiceURIs || !voicesLoadedRef.current) {
            voicesLoadedRef.current = true
            setIsLoading(false)
            return [...availableVoices]
          }
          return prevVoices
        })
      }
    }

    loadVoices()

    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current)
    }

    timeoutRef.current = setTimeout(() => {
      loadVoices()
    }, 100)

    const noVoicesTimer = setTimeout(
      () => setIsLoading(false),
      NO_VOICES_AFTER_MS
    )

    const handleVoicesChanged = () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current)
      }
      loadVoices()
    }

    window.speechSynthesis.addEventListener(
      "voiceschanged",
      handleVoicesChanged
    )

    return () => {
      clearTimeout(noVoicesTimer)
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current)
      }
      window.speechSynthesis.removeEventListener(
        "voiceschanged",
        handleVoicesChanged
      )
    }
  }, [])

  return { voices, isLoading }
}
