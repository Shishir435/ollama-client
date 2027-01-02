import { act, fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import { ChatMessageBubble } from "@/features/chat/components/chat-message-bubble"
import { ChatModelMenuContext } from "@/features/chat/components/chat-model-menu-provider"
import type { ChatMessage } from "@/types"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key
  })
}))

vi.mock("@/features/chat/hooks/use-message-export", () => ({
  useMessageExport: () => ({
    exportMessageAsJson: vi.fn(),
    exportMessageAsPdf: vi.fn()
  })
}))

vi.mock("@/features/chat/components/chat-message-container", () => ({
  ChatMessageContainer: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  )
}))

vi.mock("@/features/chat/components/chat-message-content", () => ({
  ChatMessageContent: ({ msg }: { msg: ChatMessage }) => (
    <div>{msg.content}</div>
  )
}))

vi.mock("@/features/chat/components/chat-message-editor", () => ({
  ChatMessageEditor: ({
    onSave,
    onSecondary,
    submitLabel
  }: {
    onSave: (content: string) => void
    onSecondary?: (content: string) => void
    submitLabel?: string
  }) => (
    <div>
      <button type="button" onClick={() => onSave("new text")}>
        {submitLabel}
      </button>
      {onSecondary && (
        <button type="button" onClick={() => onSecondary("new text")}>
          secondary
        </button>
      )}
    </div>
  )
}))

vi.mock("@/features/chat/components/chat-message-footer", () => ({
  ChatMessageFooter: ({
    onEdit,
    canRetry,
    onRegenerate
  }: {
    onEdit?: () => void
    canRetry?: boolean
    onRegenerate?: () => void
  }) => (
    <div>
      {canRetry && onRegenerate && (
        <button type="button" onClick={onRegenerate}>
          footer retry
        </button>
      )}
      {onRegenerate && (
        <button type="button" onClick={onRegenerate}>
          switch model
        </button>
      )}
      {onEdit && (
        <button type="button" onClick={onEdit}>
          edit
        </button>
      )}
    </div>
  )
}))

describe("ChatMessageBubble", () => {
  it("sends an edit as a new version, and can save it in place instead", () => {
    const onFork = vi.fn()
    const onUpdate = vi.fn()
    const { unmount } = render(
      <ChatMessageBubble
        msg={{ role: "user", content: "question", timestamp: 1 }}
        onFork={onFork}
        onUpdate={onUpdate}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "edit" }))
    fireEvent.click(screen.getByRole("button", { name: "chat.editor.send" }))
    expect(onFork).toHaveBeenCalledWith("new text")
    expect(onUpdate).not.toHaveBeenCalled()
    unmount()

    render(
      <ChatMessageBubble
        msg={{ role: "user", content: "question", timestamp: 1 }}
        onFork={onFork}
        onUpdate={onUpdate}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "edit" }))
    fireEvent.click(screen.getByRole("button", { name: "secondary" }))
    expect(onUpdate).toHaveBeenCalledWith("new text")
    expect(onFork).toHaveBeenCalledOnce()
  })

  it("offers only an in-place save while another turn is busy", () => {
    const onFork = vi.fn()
    const onUpdate = vi.fn()
    render(
      <ChatMessageBubble
        msg={{ role: "user", content: "question", timestamp: 1 }}
        isBusy
        onFork={onFork}
        onUpdate={onUpdate}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "edit" }))
    expect(screen.queryByRole("button", { name: "secondary" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "common.save" }))
    expect(onUpdate).toHaveBeenCalledWith("new text")
    expect(onFork).not.toHaveBeenCalled()
  })

  it("does not treat normal assistant prose as a reportable app error", () => {
    render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "The command failed, so try again after the service is up.",
          done: true,
          timestamp: 1
        }}
      />
    )

    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "chat.errors.open_issue" })
    ).not.toBeInTheDocument()
  })

  it.each([false, true])(
    "localizes a reopened budget failure with partial output=%s",
    (partial) => {
      const storedExplanation = "The request was too large."
      const partialAnswer =
        "An answer written before the tool loop hit the limit."
      render(
        <ChatMessageBubble
          msg={{
            role: "assistant",
            content: partial ? partialAnswer : storedExplanation,
            done: true,
            error: {
              code: "OLC-CONTEXT-TOO-LARGE",
              messageKey: "chat.errors.request_context_limit",
              userMessage: storedExplanation
            }
          }}
        />
      )

      expect(
        screen.getByText("chat.errors.request_context_limit")
      ).toBeInTheDocument()
      expect(screen.queryByText(storedExplanation)).toBeNull()
      expect(Boolean(screen.queryByText(partialAnswer))).toBe(partial)
    }
  )

  it("keeps model selection, Retry, and Continue reachable after a partial budget failure", async () => {
    const openModelMenu = vi.fn()
    const retry = vi.fn()
    const continueTurn = vi.fn()
    render(
      <ChatModelMenuContext
        value={{ triggerRef: { current: null }, openModelMenu }}>
        <ChatMessageBubble
          msg={{
            role: "assistant",
            content: "Partial answer",
            done: true,
            error: {
              code: "OLC-CONTEXT-TOO-LARGE",
              messageKey: "chat.errors.request_context_limit"
            }
          }}
          onRegenerate={retry}
          onContinue={continueTurn}
        />
      </ChatModelMenuContext>
    )
    for (const [name, handler] of [
      ["settings.home.choose_model", openModelMenu],
      ["common.actions.retry", retry],
      ["chat.errors.continue", continueTurn]
    ] as const) {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name }))
      })
      expect(handler).toHaveBeenCalledOnce()
    }
  })

  it("marks structured assistant errors as reportable", () => {
    render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "Provider failed",
          done: true,
          error: { kind: "provider", status: 500 },
          timestamp: 1
        }}
        announceError
      />
    )

    // A failed turn must not read as ordinary model output.
    expect(screen.getByRole("alert")).toBeInTheDocument()
    expect(
      screen.getByText("chat.errors.response_failed_title")
    ).toBeInTheDocument()
    // Support tooling waits behind More help.
    expect(
      screen.queryByRole("button", { name: "chat.errors.open_issue" })
    ).toBeNull()
    fireEvent.click(
      screen.getByRole("button", { name: "chat.errors.more_help" })
    )
    expect(
      screen.getByRole("button", { name: "chat.errors.open_issue" })
    ).toBeInTheDocument()
    expect(
      screen.getByText("chat.errors.issue_draft_notice")
    ).toBeInTheDocument()
  })

  it("says a finished turn returned no text and offers a Retry", () => {
    const retry = vi.fn()
    render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "",
          done: true,
          timestamp: 1,
          metrics: { eval_count: 40 }
        }}
        onRegenerate={retry}
      />
    )

    expect(screen.getByText("chat.empty_reply.no_text")).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "common.actions.retry" })
    )
    expect(retry).toHaveBeenCalledOnce()
    // One Retry, beside the explanation, not a second one in the footer.
    expect(screen.queryByRole("button", { name: "footer retry" })).toBeNull()
  })

  it("says a turn produced only reasoning, and keeps that reasoning", () => {
    render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "",
          thinking: "weighing it up",
          done: true,
          timestamp: 1,
          metrics: { thinkingOnlyResponse: true }
        }}
        onRegenerate={vi.fn()}
      />
    )

    expect(
      screen.getByText("chat.empty_reply.thinking_only")
    ).toBeInTheDocument()
    expect(screen.queryByText("chat.empty_reply.no_text")).toBeNull()
  })

  it("explains nothing while the turn is still running or was stopped", () => {
    const { rerender } = render(
      <ChatMessageBubble
        msg={{ role: "assistant", content: "", done: false, timestamp: 1 }}
        isStreaming
      />
    )
    expect(screen.queryByText("chat.empty_reply.no_text")).toBeNull()

    rerender(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "",
          done: true,
          timestamp: 1,
          metrics: { interrupted: true }
        }}
      />
    )
    expect(screen.queryByText("chat.empty_reply.no_text")).toBeNull()

    // Stopped by the user before the first token: no completion was reported.
    rerender(
      <ChatMessageBubble
        msg={{ role: "assistant", content: "", done: true, timestamp: 1 }}
      />
    )
    expect(screen.queryByText("chat.empty_reply.no_text")).toBeNull()
  })

  it("does not re-announce an older failure as an alert", () => {
    render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "Provider failed",
          done: true,
          error: { kind: "provider", status: 500 },
          timestamp: 1
        }}
      />
    )

    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(
      screen.getByText("chat.errors.response_failed_title")
    ).toBeInTheDocument()
  })
})

it("holds the chip Retry during Retry-After and never doubles it in the footer", async () => {
  vi.useFakeTimers()
  try {
    const retry = vi.fn()
    const { unmount } = render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "Rate limited",
          done: true,
          timestamp: Date.now(),
          error: {
            kind: "provider",
            status: 429,
            retryable: true,
            recoveryAction: "wait-retry",
            retryAfterMs: 1000
          }
        }}
        onRegenerate={retry}
      />
    )
    expect(screen.queryByRole("button", { name: "footer retry" })).toBeNull()
    expect(screen.queryByRole("button", { name: "switch model" })).toBeNull()
    expect(
      screen.getByRole("button", { name: "chat.errors.retry_in" })
    ).toBeDisabled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1001)
    })
    expect(screen.queryByRole("button", { name: "footer retry" })).toBeNull()
    fireEvent.click(
      screen.getByRole("button", { name: "common.actions.retry" })
    )
    expect(retry).toHaveBeenCalledOnce()
    unmount()
  } finally {
    vi.useRealTimers()
  }
})

describe("ChatMessageBubble recovery", () => {
  const failed = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
    role: "assistant",
    content: "Can't reach Ollama.",
    done: true,
    error: {
      kind: "network",
      userMessage: "Can't reach Ollama.",
      recoveryAction: "test-connection"
    },
    timestamp: 1,
    ...overrides
  })

  it("offers Retry on an unreachable failure from days ago", () => {
    const onRegenerate = vi.fn()
    render(
      <ChatMessageBubble
        msg={failed({ timestamp: Date.now() - 3 * 24 * 60 * 60 * 1000 })}
        onRegenerate={onRegenerate}
      />
    )

    fireEvent.click(
      screen.getByRole("button", { name: "common.actions.retry" })
    )

    expect(onRegenerate).toHaveBeenCalledOnce()
  })

  it("withholds Retry once a high-risk tool has run in the failed turn", () => {
    render(
      <ChatMessageBubble
        msg={failed({
          metrics: {
            toolRuns: [
              {
                toolId: "mcp:send",
                label: "send",
                risk: "high",
                status: "error",
                startedAt: 1
              }
            ]
          }
        })}
        onRegenerate={vi.fn()}
        announceError
      />
    )

    expect(
      screen.queryByRole("button", { name: "common.actions.retry" })
    ).toBeNull()
    expect(
      screen.getByRole("button", { name: "chat.errors.more_help" })
    ).toBeInTheDocument()
  })

  it("withholds the footer regenerate too once a tool changed something", () => {
    render(
      <ChatMessageBubble
        msg={failed({
          error: { kind: "network", userMessage: "x", retryable: true },
          metrics: {
            toolRuns: [
              {
                toolId: "save_artifact",
                label: "save",
                risk: "medium",
                status: "done",
                startedAt: 1
              }
            ]
          }
        })}
        onRegenerate={vi.fn()}
      />
    )

    expect(screen.queryByRole("button", { name: "footer retry" })).toBeNull()
    expect(screen.queryByRole("button", { name: "switch model" })).toBeNull()
  })

  it("offers one Retry, in the error chips, after only read-only tools ran", () => {
    render(
      <ChatMessageBubble
        msg={failed({
          metrics: {
            toolRuns: [
              {
                toolId: "read_tab",
                label: "read",
                risk: "low",
                status: "done",
                startedAt: 1
              }
            ]
          }
        })}
        onRegenerate={vi.fn()}
      />
    )

    expect(
      screen.getAllByRole("button", { name: "common.actions.retry" })
    ).toHaveLength(1)
    expect(screen.queryByRole("button", { name: "switch model" })).toBeNull()
  })

  it("shows Continue once the bubble becomes the latest failed turn", () => {
    const msg = failed({
      content: "The first half of the answer",
      error: { kind: "provider", userMessage: "The stream dropped." }
    })
    const onContinue = vi.fn()
    const { rerender } = render(<ChatMessageBubble msg={msg} />)
    expect(
      screen.queryByRole("button", { name: "chat.errors.continue" })
    ).toBeNull()

    rerender(<ChatMessageBubble msg={msg} onContinue={onContinue} />)
    fireEvent.click(
      screen.getByRole("button", { name: "chat.errors.continue" })
    )

    expect(onContinue).toHaveBeenCalledOnce()
  })

  it("offers Compact only while the chat holds an earlier turn", () => {
    const msg = failed({
      content: "too long",
      error: {
        kind: "validation",
        code: "OLC-CONTEXT-TOO-LARGE",
        messageKey: "chat.errors.request_context_limit"
      }
    })
    const compact = () =>
      screen.queryByRole("button", { name: "smart.compact" })
    const { rerender } = render(
      <ChatMessageBubble msg={msg} announceError hasEarlierTurns />
    )
    expect(compact()).toBeInTheDocument()

    rerender(
      <ChatMessageBubble msg={msg} announceError hasEarlierTurns={false} />
    )
    expect(compact()).toBeNull()
  })

  it("offers Continue, keeping the partial text, when the stream broke part-way", () => {
    const onContinue = vi.fn()
    render(
      <ChatMessageBubble
        msg={failed({
          content: "The first half of the answer",
          error: {
            kind: "provider",
            userMessage: "The stream dropped.",
            code: "OLC-STREAM-DROPPED"
          }
        })}
        onRegenerate={vi.fn()}
        onContinue={onContinue}
      />
    )

    expect(screen.getByText("The first half of the answer")).toBeInTheDocument()
    expect(screen.getByText("The stream dropped.")).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "chat.errors.continue" })
    )
    expect(onContinue).toHaveBeenCalledOnce()
  })

  it("offers no Continue after a tool already changed something outside the chat", () => {
    render(
      <ChatMessageBubble
        msg={failed({
          content: "Saved the first file and",
          error: { userMessage: "The stream dropped." },
          metrics: {
            toolRuns: [
              {
                toolId: "save_artifact",
                label: "Save",
                status: "done",
                startedAt: 1
              }
            ]
          }
        })}
        onRegenerate={vi.fn()}
        onContinue={vi.fn()}
      />
    )

    expect(
      screen.queryByRole("button", { name: "chat.errors.continue" })
    ).toBeNull()
  })

  it("offers no Continue when nothing was written before the failure", () => {
    render(
      <ChatMessageBubble
        msg={failed()}
        onRegenerate={vi.fn()}
        onContinue={vi.fn()}
      />
    )

    expect(
      screen.queryByRole("button", { name: "chat.errors.continue" })
    ).toBeNull()
  })
})

describe("ChatMessageBubble context trimming", () => {
  it("tells the user when the page was cut to fit the model's context", () => {
    render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "Here is the summary",
          done: true,
          metrics: { tabContextTruncated: true }
        }}
      />
    )

    expect(screen.getByText("chat.context.trimmed")).toBeInTheDocument()
  })

  it("says nothing about trimming when the whole page fit", () => {
    render(
      <ChatMessageBubble
        msg={{
          role: "assistant",
          content: "Here is the summary",
          done: true,
          metrics: { tabContextTruncated: false }
        }}
      />
    )

    expect(screen.queryByText("chat.context.trimmed")).toBeNull()
  })

  it("does not show it while the answer is still being written", () => {
    render(
      <ChatMessageBubble
        isStreaming
        msg={{
          role: "assistant",
          content: "Here is",
          metrics: { tabContextTruncated: true }
        }}
      />
    )

    expect(screen.queryByText("chat.context.trimmed")).toBeNull()
  })

  it("says when an answer ran into the length limit, and offers to go on", () => {
    const onContinue = vi.fn()
    const msg: ChatMessage = {
      role: "assistant",
      content: "The first half",
      done: true,
      timestamp: 1,
      metrics: { truncated: true, eval_count: 4 }
    }
    const { rerender } = render(
      <ChatMessageBubble msg={msg} onContinue={onContinue} />
    )
    expect(screen.getByText("chat.cut_off")).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "chat.errors.continue" })
    )
    expect(onContinue).toHaveBeenCalledOnce()

    /** An older answer keeps the notice; there is nothing left to go on from. */
    rerender(<ChatMessageBubble msg={msg} />)
    expect(screen.getByText("chat.cut_off")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "chat.errors.continue" })
    ).toBeNull()

    rerender(<ChatMessageBubble msg={msg} isStreaming />)
    expect(screen.queryByText("chat.cut_off")).toBeNull()
  })
})
