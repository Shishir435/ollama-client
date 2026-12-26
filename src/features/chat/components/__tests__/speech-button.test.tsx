import { render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const speech = vi.hoisted(() => ({
  speakingText: null as string | null,
  voices: [{}] as object[],
  toggle: vi.fn()
}))
vi.mock("@/features/chat/hooks/use-speech-synthesis", () => ({
  useSpeechSynthesis: () => ({
    speakingText: speech.speakingText,
    toggle: speech.toggle,
    isLoadingVoices: false,
    voices: speech.voices
  })
}))

import { SpeechButton } from "../speech-button"

describe("SpeechButton", () => {
  beforeEach(() => {
    speech.speakingText = null
    speech.voices = [{}]
  })

  it("reads as a speaker while idle and a stop square while speaking, never a microphone", () => {
    const { container, rerender } = render(<SpeechButton text="hello" />)
    expect(container.querySelector("svg")?.getAttribute("class")).toMatch(
      /volume/
    )
    expect(container.querySelector(".lucide-mic")).toBeNull()

    speech.speakingText = "hello"
    rerender(<SpeechButton text="hello" />)
    expect(
      screen.getByRole("button", { name: "chat.speech.stop_speaking" })
    ).toBeInTheDocument()
    expect(container.querySelector(".lucide-square")).not.toBeNull()
    expect(container.querySelector(".lucide-mic-off")).toBeNull()
  })

  it("says so when this device has no voices", () => {
    speech.voices = []
    render(<SpeechButton text="hello" />)
    expect(
      screen.getByRole("button", {
        name: "chat.voice_selector.no_voices_available"
      })
    ).toBeDisabled()
  })
})
