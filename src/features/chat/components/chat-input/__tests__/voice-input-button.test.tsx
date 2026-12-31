import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  speech: {} as {
    onLiveTranscript: (final: string, interim: string) => void
    onFinalTranscript: (text: string) => void
  }
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock("@/features/chat/hooks/use-speech-recognition", () => ({
  useSpeechRecognition: (callbacks: typeof mocks.speech) => {
    mocks.speech = callbacks
    return { supported: true, listening: false, preparing: false, toggle() {} }
  }
}))

import { TooltipProvider } from "@/components/ui/tooltip"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { VoiceInputButton } from "../voice-input-button"

const input = () => chatInputStore.getState().input
const say = (final: string, interim = "") =>
  act(() => mocks.speech.onLiveTranscript(final, interim))

beforeEach(() => {
  chatInputStore.getState().setInput("Note:")
  render(
    <TooltipProvider>
      <VoiceInputButton />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole("button"))
})
afterEach(cleanup)

describe("dictation", () => {
  it("adds what is said to the text there was", () => {
    say("buy", "mil")
    expect(input()).toBe("Note: buy mil")
    act(() => mocks.speech.onFinalTranscript("buy milk"))
    expect(input()).toBe("Note: buy milk")
  })

  it.each([
    ["was sent", ""],
    ["was edited", "Note: buy bread"]
  ])("leaves the composer alone once the text %s", (_what, now) => {
    say("buy")
    act(() => chatInputStore.getState().setInput(now))
    say("buy milk")
    act(() => mocks.speech.onFinalTranscript("buy milk"))
    expect(input()).toBe(now)
  })
})
