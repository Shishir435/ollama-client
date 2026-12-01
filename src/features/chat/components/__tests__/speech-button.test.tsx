import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const speech = vi.hoisted(() => ({
  speakingText: null as string | null,
  toggle: vi.fn()
}))
vi.mock("@/features/chat/hooks/use-speech-synthesis", () => ({
  useSpeechSynthesis: () => ({
    speakingText: speech.speakingText,
    toggle: speech.toggle,
    isLoadingVoices: false
  })
}))

import { SpeechButton } from "../speech-button"

describe("SpeechButton", () => {
  it("reads as a speaker while idle and a stop square while speaking, never a microphone", () => {
    speech.speakingText = null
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
})
