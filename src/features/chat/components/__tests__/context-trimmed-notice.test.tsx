import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { openOptionsInTab } from "@/lib/browser-api"
import type { ChatMessage } from "@/types"
import {
  ContextTrimmedNotice,
  wasPageContextTrimmed
} from "../context-trimmed-notice"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
const limits = vi.hoisted(() => ({ tab: 0, rag: 0 }))
vi.mock("@/lib/storage/setting-access", () => ({
  readSetting: async ({ key }: { key: string }) =>
    key.includes("tab") ? limits.tab : limits.rag
}))
vi.mock("@/lib/browser-api", () => ({
  openOptionsInTab: vi.fn(),
  runtime: { getURL: (path: string) => `chrome-extension://test/${path}` }
}))

const assistant = (tabContextTruncated?: boolean): ChatMessage => ({
  role: "assistant",
  content: "Answer",
  metrics: { tabContextTruncated }
})

describe("page-trimmed notice", () => {
  it("is shown only for an answer whose page text was cut", () => {
    expect(wasPageContextTrimmed(assistant(true))).toBe(true)
    expect(wasPageContextTrimmed(assistant(false))).toBe(false)
    expect(wasPageContextTrimmed(assistant(undefined))).toBe(false)
    expect(wasPageContextTrimmed({ ...assistant(true), role: "user" })).toBe(
      false
    )
  })

  it.each([
    [12_000, 16_000, "max-tab-context-chars"],
    [24_000, 16_000, "max-rag-context-chars"]
  ])("links to the limit that cut the page", async (tab, rag, focus) => {
    limits.tab = tab
    limits.rag = rag
    render(<ContextTrimmedNotice />)

    expect(screen.getByText("chat.context.trimmed")).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "chat.context.trimmed_action" })
    )

    await vi.waitFor(() =>
      expect(openOptionsInTab).toHaveBeenLastCalledWith(
        `chrome-extension://test/options.html?tab=knowledge&focus=${focus}`
      )
    )
  })
})
