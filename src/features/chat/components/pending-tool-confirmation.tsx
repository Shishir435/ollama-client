import { ShieldAlert } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { runtime } from "@/lib/browser-api"
import { MESSAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import {
  type ApprovalScope,
  allowedScopesForRisk,
  defaultScopeForRisk
} from "@/lib/tools/approval/approval-policy"
import type { ChatMessage, ToolRun } from "@/types"

const runLabel = (run: ToolRun, t: (key: string) => string): string =>
  run.displayNameKey ? t(run.displayNameKey) : run.label

/**
 * What the call will send, for a tool that writes no summary of its own.
 * Approving "a connector tool" without it means approving anything.
 */
const callDetails = (run: ToolRun): string | undefined => {
  if (run.confirmationSummary) return run.confirmationSummary
  const lines = Object.entries(run.args ?? {})
    .map(([name, value]) => {
      const text =
        typeof value === "string" ? value : JSON.stringify(value, null, 2)
      return `${name}: ${text}`
    })
    .join("\n")
  return lines || undefined
}

/** Host shown in the prompt for an origin-bound call ("github.com"). */
const originHost = (origin?: string): string | undefined => {
  if (!origin) return undefined
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

/**
 * Stable ref callback: runs on mount only, so the prompt takes focus when it
 * appears without re-stealing it on later renders, and no button is focused.
 */
const focusOnMount = (element: HTMLDivElement | null) => {
  element?.focus()
}

const SCOPE_LABEL_KEYS: Record<ApprovalScope, string> = {
  once: "chat.tool_confirmation.allow_once",
  session: "chat.tool_confirmation.allow_session",
  always: "chat.tool_confirmation.allow_always"
}

/**
 * Sticky approval prompt shown just above the composer while a tool call awaits
 * the user's decision. Scans the visible messages' tool runs for an
 * `awaiting-confirmation` status and posts the decision back via a CONFIRM_TOOL
 * runtime message (keyed by the tool-call id) with the chosen grant scope. The
 * offered scopes follow the tool's risk level: medium may be granted for the
 * chat at most, high adds "always allow" (but defaults to once), critical only
 * ever allows a single call. Renders nothing when idle.
 */
export const PendingToolConfirmation = ({
  messages
}: {
  messages: ChatMessage[]
}) => {
  const { t } = useTranslation()
  /**
   * Locally answered prompts hide instantly; the loop also updates the run
   * status. Keys are scoped to the owning message — callIds alone can repeat
   * across turns, and a bare-callId set would silently swallow the second
   * prompt while the background waits forever.
   */
  const [responded, setResponded] = useState<Set<string>>(new Set())

  const respond = (
    key: string,
    callId: string,
    approved: boolean,
    scope?: ApprovalScope
  ) => {
    setResponded((prev) => new Set(prev).add(key))
    void runtime
      .sendMessage({
        type: MESSAGE_KEYS.PROVIDER.CONFIRM_TOOL,
        payload: { callId, approved, scope }
      })
      .catch((error: unknown) => {
        /**
         * If the service worker was reaped, the pending confirmation is gone
         * with it — the stream ended too, so there is nothing to recover.
         */
        logger.warn("Tool confirmation reply failed", "PendingToolConfirm", {
          error
        })
      })
  }

  const pending = messages.flatMap((message, messageIndex) =>
    (message.metrics?.toolRuns ?? [])
      .filter(
        (run): run is ToolRun & { callId: string } =>
          run.status === "awaiting-confirmation" && run.callId !== undefined
      )
      .map((run) => ({
        run,
        key: `${message.id ?? messageIndex}:${run.callId}`
      }))
      .filter(({ key }) => !responded.has(key))
  )

  useEffect(() => {
    if (pending.length === 0) return
    const keepAlive = () => {
      void runtime
        .sendMessage({ type: MESSAGE_KEYS.APP.KEEP_TOOL_LOOP_ALIVE })
        .catch(() => undefined)
    }
    keepAlive()
    const interval = window.setInterval(keepAlive, 20_000)
    return () => window.clearInterval(interval)
  }, [pending.length])

  if (pending.length === 0) return null

  return (
    <div className="mx-auto mb-2 max-w-4xl px-2">
      {pending.map(({ run, key }) => {
        /**
         * A run that paused for approval is at least high risk unless declared
         * otherwise — never offer broad grants on missing metadata.
         */
        const risk = run.risk ?? "high"
        const scopes = allowedScopesForRisk(risk).filter(
          (scope) => scope !== "always" || (run.taintGeneration ?? 0) === 0
        )
        const primaryScope = defaultScopeForRisk(risk)
        const details = callDetails(run)

        return (
          <div
            key={key}
            ref={focusOnMount}
            role="alertdialog"
            aria-labelledby={`tool-confirm-title-${key}`}
            tabIndex={-1}
            className="flex flex-col gap-2 rounded-panel outline-none focus-visible:ring-2 focus-visible:ring-ring border border-app-primary/30 bg-app-primary-soft/50 p-2.5 text-xs shadow-xs">
            <div className="flex items-start gap-2">
              <ShieldAlert className="icon-sm mt-0.5 shrink-0 text-app-primary" />
              <div className="min-w-0">
                <div id={`tool-confirm-title-${key}`} className="font-medium">
                  {t("chat.tool_confirmation.title")}
                </div>
                <div className="mt-0.5 text-muted-foreground">
                  {originHost(run.origin)
                    ? t("chat.tool_confirmation.body_on_origin", {
                        action: runLabel(run, t),
                        origin: originHost(run.origin)
                      })
                    : t("chat.tool_confirmation.body", {
                        action: runLabel(run, t)
                      })}
                </div>
                {/*
                  What the call will do, in the model's words or as its
                  arguments, and whatever the tool says must be read before it
                  is allowed. Plain text: it is model output.
                */}
                {details && (
                  <p className="mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap wrap-break-word rounded-control bg-surface-sunken px-2 py-1 text-foreground">
                    {details}
                  </p>
                )}
                {run.confirmationNotes?.map((note) => (
                  <p key={note} className="mt-1 text-muted-foreground">
                    {t(note)}
                  </p>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="h-auto min-h-control-sm max-w-full whitespace-normal py-1"
                onClick={() => respond(key, run.callId, false)}>
                {t("chat.tool_confirmation.deny")}
              </Button>
              {scopes
                .filter((scope) => scope !== primaryScope)
                .map((scope) => (
                  <Button
                    key={scope}
                    variant="outline"
                    size="sm"
                    className="h-auto min-h-control-sm max-w-full whitespace-normal py-1"
                    onClick={() => respond(key, run.callId, true, scope)}>
                    {t(SCOPE_LABEL_KEYS[scope])}
                  </Button>
                ))}
              <Button
                size="sm"
                className="h-auto min-h-control-sm max-w-full whitespace-normal py-1"
                onClick={() => respond(key, run.callId, true, primaryScope)}>
                {t(SCOPE_LABEL_KEYS[primaryScope])}
              </Button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
