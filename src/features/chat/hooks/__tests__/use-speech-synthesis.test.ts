import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  useSpeechSynthesis,
  useStopSpeechOnChatChange
} from "../use-speech-synthesis"

// --- Utterance mock ---
type UtteranceHandlers = {
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
}

class MockUtterance implements UtteranceHandlers {
  text: string
  rate = 1
  pitch = 1
  lang = ""
  voice: SpeechSynthesisVoice | null = null
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: (() => void) | null = null

  constructor(text: string) {
    this.text = text
  }
}

// --- SpeechSynthesis mock ---
const mockSynth = {
  speaking: false,
  speak: vi.fn<(utterance: MockUtterance) => void>(),
  cancel: vi.fn()
}

const lastUtterance = () => mockSynth.speak.mock.calls.at(-1)?.[0]

// --- Store mock ---
const mockSetSpeakingText = vi.fn()
let mockSpeakingText: string | null = null

vi.mock("@/features/chat/stores/speech-store", () => {
  const state = () => ({
    speakingText: mockSpeakingText,
    setSpeakingText: mockSetSpeakingText
  })
  return { useSpeechStore: Object.assign(state, { getState: state }) }
})

const makeVoice = (voiceURI: string, lang: string, localService = true) =>
  ({ voiceURI, name: voiceURI, lang, localService }) as SpeechSynthesisVoice

const mockVoice = makeVoice("voice-en", "en-US")
let mockVoices = [mockVoice]

vi.mock("@/features/chat/hooks/use-voice", () => ({
  useVoices: () => ({ voices: mockVoices, isLoading: false })
}))

const detectLanguage = vi.hoisted(() => vi.fn())
vi.mock("@/lib/browser-api", () => ({
  browser: { i18n: { detectLanguage } }
}))

const detected = (language: string, isReliable = true) => ({
  isReliable,
  languages: [{ language, percentage: 99 }]
})

vi.mock("@/features/chat/hooks/use-speech-settings", () => ({
  useSpeechSettings: () => ({ rate: 1.2, pitch: 0.9, voiceURI: "voice-en" })
}))

vi.mock("@/lib/text-utils", () => ({
  markdownToSpeechText: (text: string) => text.replace(/\*\*/g, "")
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockSpeakingText = null
  mockSynth.speaking = false
  mockVoices = [mockVoice]
  detectLanguage.mockResolvedValue(detected("en"))
  global.SpeechSynthesisUtterance = MockUtterance as never
  Object.defineProperty(window, "speechSynthesis", {
    value: mockSynth,
    configurable: true,
    writable: true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("useSpeechSynthesis", () => {
  it("calls speechSynthesis.speak with a stripped utterance", async () => {
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.speak("Hello **world**")
    })

    expect(mockSynth.speak).toHaveBeenCalledOnce()
    expect(lastUtterance()?.text).toBe("Hello world")
  })

  it("applies rate, pitch and matched voice to utterance", async () => {
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.speak("Test")
    })

    expect(lastUtterance()?.rate).toBe(1.2)
    expect(lastUtterance()?.pitch).toBe(0.9)
    expect(lastUtterance()?.voice).toBe(mockVoice)
  })

  it("does not speak when speakingText is already set", async () => {
    mockSpeakingText = "already speaking"
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.speak("New text")
    })

    expect(mockSynth.speak).not.toHaveBeenCalled()
  })

  it("cancels existing speech before starting new utterance", async () => {
    mockSynth.speaking = true
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.speak("New text")
    })

    expect(mockSynth.cancel).toHaveBeenCalledOnce()
    expect(mockSynth.speak).toHaveBeenCalledOnce()
  })

  it("utterance.onstart sets speakingText to the markdown input", async () => {
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.speak("Hello")
    })

    lastUtterance()?.onstart?.()
    expect(mockSetSpeakingText).toHaveBeenCalledWith("Hello")
  })

  it("utterance.onend clears speakingText", async () => {
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.speak("Hello")
    })

    lastUtterance()?.onend?.()
    expect(mockSetSpeakingText).toHaveBeenCalledWith(null)
  })

  it("utterance.onerror clears speakingText", async () => {
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.speak("Hello")
    })

    lastUtterance()?.onerror?.()
    expect(mockSetSpeakingText).toHaveBeenCalledWith(null)
  })

  it("stop() cancels synthesis and clears speakingText when speaking", async () => {
    mockSynth.speaking = true
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.stop()
    })

    expect(mockSynth.cancel).toHaveBeenCalledOnce()
    expect(mockSetSpeakingText).toHaveBeenCalledWith(null)
  })

  it("stop() does nothing when synthesis is not speaking", async () => {
    mockSynth.speaking = false
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.stop()
    })

    expect(mockSynth.cancel).not.toHaveBeenCalled()
  })

  it("toggle() stops when speakingText matches the argument", async () => {
    mockSpeakingText = "current text"
    mockSynth.speaking = true
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.toggle("current text")
    })

    expect(mockSynth.cancel).toHaveBeenCalledOnce()
  })

  it("toggle() speaks when speakingText does not match", async () => {
    mockSpeakingText = null
    const { result } = renderHook(() => useSpeechSynthesis())

    await act(async () => {
      result.current.toggle("new text")
    })

    expect(mockSynth.speak).toHaveBeenCalledOnce()
  })

  it("keeps reading when a message leaves the screen", () => {
    const { unmount } = renderHook(() => useSpeechSynthesis())
    unmount()
    expect(mockSynth.cancel).not.toHaveBeenCalled()
  })

  it("stops when the chat changes and when it closes", () => {
    const { rerender, unmount } = renderHook(
      ({ id }) => useStopSpeechOnChatChange(id),
      { initialProps: { id: "chat-1" } }
    )
    rerender({ id: "chat-1" })
    expect(mockSynth.cancel).not.toHaveBeenCalled()
    rerender({ id: "chat-2" })
    expect(mockSynth.cancel).toHaveBeenCalledOnce()
    unmount()
    expect(mockSynth.cancel).toHaveBeenCalledTimes(2)
    expect(mockSetSpeakingText).toHaveBeenLastCalledWith(null)
  })

  it("does not start after the chat changed while it was preparing", async () => {
    const speech = renderHook(() => useSpeechSynthesis())
    const chat = renderHook(() => useStopSpeechOnChatChange("chat-1"))
    await act(async () => {
      void speech.result.current.speak("Hello")
      chat.unmount()
    })
    expect(mockSynth.speak).not.toHaveBeenCalled()
  })

  it("reads text in another language with a voice that speaks it", async () => {
    const hindi = makeVoice("voice-hi", "hi-IN")
    mockVoices = [mockVoice, makeVoice("online-hi", "hi-IN", false), hindi]
    detectLanguage.mockResolvedValue(detected("hi"))
    const { result } = renderHook(() => useSpeechSynthesis())
    await act(async () => {
      result.current.speak("नमस्ते दुनिया")
    })
    expect(lastUtterance()?.voice).toBe(hindi)
    expect(lastUtterance()?.lang).toBe("hi-IN")
  })

  it.each([
    ["only an online voice speaks the language", detected("hi")],
    ["the browser is not sure of the language", detected("hi", false)]
  ])("keeps the chosen voice when %s", async (_case, answer) => {
    mockVoices = [mockVoice, makeVoice("online-hi", "hi-IN", false)]
    detectLanguage.mockResolvedValue(answer)
    const { result } = renderHook(() => useSpeechSynthesis())
    await act(async () => {
      result.current.speak("नमस्ते")
    })
    expect(lastUtterance()?.voice).toBe(mockVoice)
  })

  it("exposes speakingText, isLoadingVoices, and voices from store/hook", () => {
    mockSpeakingText = "reading..."
    const { result } = renderHook(() => useSpeechSynthesis())

    expect(result.current.speakingText).toBe("reading...")
    expect(result.current.isLoadingVoices).toBe(false)
    expect(result.current.voices).toContain(mockVoice)
  })
})
