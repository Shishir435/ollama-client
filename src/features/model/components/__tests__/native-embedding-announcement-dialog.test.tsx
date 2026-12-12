import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NativeEmbeddingAnnouncementDialog } from "../native-embedding-announcement-dialog"

const fixture = vi.hoisted(() => ({
  mode: "external",
  migration: "idle",
  failed: false,
  busy: false,
  dismissed: false,
  stage: "complete",
  settings: new Map<string, boolean>(),
  listeners: new Set<(changes: Record<string, unknown>) => void>(),
  command: vi.fn()
}))
vi.mock("../../hooks/use-native-embeddings", () => ({
  useNativeEmbeddings: () => ({
    state: {
      mode: fixture.mode,
      migration: fixture.migration,
      failed: fixture.failed,
      current: 3,
      total: 9
    },
    dismissed: fixture.dismissed,
    busy: fixture.busy,
    error: false,
    command: fixture.command
  })
}))
vi.mock("@/lib/browser-api", () => ({
  browser: {
    storage: {
      onChanged: {
        addListener: (listener: (changes: Record<string, unknown>) => void) =>
          fixture.listeners.add(listener),
        removeListener: (
          listener: (changes: Record<string, unknown>) => void
        ) => fixture.listeners.delete(listener)
      }
    }
  }
}))
vi.mock("@/lib/onboarding/state", () => ({
  getOnboardingState: async () => ({ stage: fixture.stage })
}))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: async ({ key }: { key: string }) =>
    fixture.settings.get(key) ?? false
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const title = "settings.embeddings.bundled.title"
const renderSettled = async () => {
  await act(async () => {
    render(<NativeEmbeddingAnnouncementDialog />)
  })
}

describe("embedding upgrade announcement", () => {
  beforeEach(() => {
    fixture.mode = "external"
    fixture.migration = "idle"
    fixture.failed = false
    fixture.busy = false
    fixture.dismissed = false
    fixture.stage = "complete"
    fixture.settings.clear()
    fixture.listeners.clear()
    fixture.command.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())

  it("closes without migrating and persists the keep choice", async () => {
    await renderSettled()
    fireEvent.click(await screen.findByRole("button", { name: "common.close" }))
    expect(fixture.command).toHaveBeenCalledWith("dismiss")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("can close the announcement while migration is running", async () => {
    fixture.busy = true
    await renderSettled()
    fireEvent.click(await screen.findByRole("button", { name: "common.close" }))
    expect(fixture.command).toHaveBeenCalledWith("dismiss")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it.each([
    [false, ["common.cancel"]],
    [true, ["common.cancel", "settings.embeddings.bundled.resume"]]
  ] as const)(
    "offers only valid rebuild controls (failed: %s)",
    async (failed, labels) => {
      fixture.migration = "building"
      fixture.failed = failed
      await renderSettled()
      const dialog = await screen.findByRole("dialog", { name: title })
      const buttons = Array.from(dialog.querySelectorAll("button"))
        .map((button) => button.textContent)
        .filter(Boolean)
      expect(buttons).toEqual(labels)
      if (failed) {
        fireEvent.click(screen.getByText("settings.embeddings.bundled.resume"))
        expect(fixture.command).toHaveBeenCalledWith("resume")
      }
    }
  )

  it.each(["fresh", "dismissed", "onboarding"])(
    "does not show for %s profiles",
    async (profile) => {
      if (profile === "fresh") fixture.mode = "bundled"
      if (profile === "dismissed") fixture.dismissed = true
      if (profile === "onboarding") fixture.stage = "privacy"
      await renderSettled()
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(fixture.command).not.toHaveBeenCalled()
    }
  )
})
