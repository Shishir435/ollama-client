import { fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import type { useNativeEmbeddings } from "../../hooks/use-native-embeddings"
import { NativeEmbeddingSection } from "../native-embedding-section"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock("../native-embedding-fields", () => ({
  NativeEmbeddingFields: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  )
}))

const { setWorkers } = vi.hoisted(() => ({ setWorkers: vi.fn() }))
vi.mock("@/hooks/use-setting", () => ({ useSetting: () => [0, setWorkers] }))

describe("NativeEmbeddingSection", () => {
  it("lets the user pick at least two workers for the built-in model only", async () => {
    render(
      <NativeEmbeddingSection
        native={
          {
            state: { mode: "bundled", migration: "idle" },
            busy: false
          } as ReturnType<typeof useNativeEmbeddings>
        }>
        <div />
      </NativeEmbeddingSection>
    )
    const workers = screen.getByRole("combobox")
    expect(workers).toHaveTextContent(
      "settings.embeddings.bundled.workers_auto"
    )
    fireEvent.click(workers)
    const options = await screen.findAllByRole("option")
    expect(options.map((option) => option.textContent)).toEqual([
      "settings.embeddings.bundled.workers_auto",
      "2",
      "3",
      "4"
    ])
    fireEvent.click(
      screen.getByLabelText("settings.embeddings.bundled.mode_external")
    )
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
  })

  it("attaches the deep-link focus handler when its fieldset mounts later", () => {
    const baseNative = { state: null, busy: false } as unknown as ReturnType<
      typeof useNativeEmbeddings
    >
    const { rerender } = render(
      <NativeEmbeddingSection native={baseNative}>
        <div data-testid="external-provider-fields" />
      </NativeEmbeddingSection>
    )

    const loadedNative = {
      ...baseNative,
      state: { mode: "bundled", migration: "idle" }
    } as ReturnType<typeof useNativeEmbeddings>
    rerender(
      <NativeEmbeddingSection native={loadedNative}>
        <div data-testid="external-provider-fields" />
      </NativeEmbeddingSection>
    )

    fireEvent.focus(
      screen.getByLabelText("settings.embeddings.bundled.mode_title")
    )

    expect(
      screen.getByRole("radio", {
        name: "settings.embeddings.bundled.mode_external"
      })
    ).toBeChecked()
    expect(screen.getByTestId("external-provider-fields")).toBeInTheDocument()
  })
})
