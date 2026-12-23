import { act, renderHook } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import { useMessageExport } from "@/features/chat/hooks/use-message-export"
import {
  createTemporaryChatId,
  TEMPORARY_ROW_ID_MIN
} from "@/lib/temporary-chat"
import type { ChatSession } from "@/types"
import { useChatExport } from "../use-export-chat"

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  exportSession: vi.fn(),
  exportMessage: vi.fn()
}))
vi.mock("@/hooks/use-toast", () => ({
  toast: mocks.toast,
  useToast: () => ({ toast: mocks.toast })
}))
vi.mock("@/lib/repositories/chat-history", () => ({
  getMessagesBySessionOrderedByTimestamp: vi.fn(async () => []),
  getFilesByMessageIds: vi.fn(async () => [])
}))
vi.mock("@/lib/exporters/pdf-exporter", () => ({
  pdfExporter: {
    exportSession: mocks.exportSession,
    exportMessage: mocks.exportMessage
  }
}))

beforeEach(() => vi.clearAllMocks())

/** A PDF is printed from a copy in localStorage. */
it("prints no PDF of a temporary chat, and says why", async () => {
  const session = (id: string) => ({ id, title: "Chat" }) as ChatSession
  const chat = renderHook(() => useChatExport()).result.current
  const message = renderHook(() => useMessageExport()).result.current
  await act(async () => {
    await chat.exportSessionAsPdf(session(createTemporaryChatId()))
    await message.exportMessageAsPdf({
      id: TEMPORARY_ROW_ID_MIN,
      role: "assistant",
      content: "words"
    })
  })
  expect(mocks.exportSession).not.toHaveBeenCalled()
  expect(mocks.exportMessage).not.toHaveBeenCalled()
  expect(mocks.toast).toHaveBeenCalledTimes(2)
  expect(mocks.toast).toHaveBeenCalledWith({
    description: "temporary_chat.pdf_off"
  })

  await act(async () => {
    await chat.exportSessionAsPdf(session("saved"))
  })
  expect(mocks.exportSession).toHaveBeenCalledOnce()
})
