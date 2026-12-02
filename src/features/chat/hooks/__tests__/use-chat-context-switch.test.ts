import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  sessions: [] as Array<{
    id: string
    contextOverrides?: Record<string, boolean>
  }>,
  currentSessionId: "s1" as string | null,
  deviceDefault: false,
  createSession: vi.fn(async () => {
    state.sessions = [...state.sessions, { id: "created" }]
    state.currentSessionId = "created"
    return "created"
  }),
  setSessionContextSwitch: vi.fn(
    async (id: string, key: string, value: boolean) => {
      state.sessions = state.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              contextOverrides: { ...session.contextOverrides, [key]: value }
            }
          : session
      )
    }
  )
}))

vi.mock("@/features/sessions/stores/chat-session-store", () => ({
  chatSessionStore: { getState: () => state },
  useChatSessions: () => ({
    sessions: state.sessions,
    currentSessionId: state.currentSessionId
  })
}))
vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [state.deviceDefault, vi.fn()]
}))

import {
  setChatContextSwitch,
  useChatContextSwitch
} from "../use-chat-context-switch"

beforeEach(() => {
  vi.clearAllMocks()
  state.sessions = [{ id: "s1" }, { id: "s2", contextOverrides: { web: true } }]
  state.currentSessionId = "s1"
  state.deviceDefault = false
})

describe("useChatContextSwitch", () => {
  it("shows the device default until the chat makes its own choice", () => {
    state.deviceDefault = true
    expect(
      renderHook(() => useChatContextSwitch("web")).result.current[0]
    ).toBe(true)
    state.currentSessionId = "s2"
    state.deviceDefault = false
    expect(
      renderHook(() => useChatContextSwitch("web")).result.current[0]
    ).toBe(true)
  })

  it("saves the choice to the open chat only", async () => {
    const { result } = renderHook(() => useChatContextSwitch("knowledge"))
    await act(() => result.current[1](true))
    expect(state.setSessionContextSwitch).toHaveBeenCalledWith(
      "s1",
      "knowledge",
      true
    )
    expect(state.sessions.find((s) => s.id === "s2")?.contextOverrides).toEqual(
      { web: true }
    )
  })

  it("creates the first chat once for quick clicks made before it exists", async () => {
    state.sessions = []
    state.currentSessionId = null
    await act(async () => {
      void setChatContextSwitch("tabs", true)
      await setChatContextSwitch("web", false)
    })
    expect(state.createSession).toHaveBeenCalledTimes(1)
    expect(state.sessions).toEqual([
      { id: "created", contextOverrides: { tabs: true, web: false } }
    ])
  })
})
