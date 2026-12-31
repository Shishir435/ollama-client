import type { DiagnosticsGetBundleResult } from "@ollama-client/contracts/diagnostics-rpc"
import { RpcMethod } from "@ollama-client/contracts/rpc"
import { Bug, Check, ChevronDown, Copy, Loader2 } from "lucide-react"
import { useCallback, useContext, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useRecoveryCooldown } from "@/features/chat/hooks/use-recovery-cooldown"
import {
  type ErrorRecoveryAction,
  type ErrorRecoveryContext,
  resolveErrorRecoveryActions
} from "@/features/chat/lib/error-recovery-actions"
import { chatInputStore } from "@/features/chat/stores/chat-input-store"
import { openSettingsFocus } from "@/features/settings/open-settings-focus"
import { useNow } from "@/hooks/use-now"
import { useToast } from "@/hooks/use-toast"
import { openExternalUrl } from "@/lib/browser-api"
import { cn } from "@/lib/class-names"
import {
  buildChatMessageErrorReportUrl,
  type SafeErrorChecks
} from "@/lib/error-report"
import { isAppError } from "@/lib/error-utils"
import { sanitizeProviderBaseUrl } from "@/lib/error-utils"
import { logger } from "@/lib/logger"
import { extensionRpcClient } from "@/protocol/extension-client"
import type { ChatMessage } from "@/types"
import { ChatModelMenuContext } from "./chat-model-menu-provider"

/**
 * Compact chips fit the narrow side panel and wrap as needed. `min-w-0`
 * lets a long label truncate within its chip.
 */
const errorChipCls =
  "h-6 min-w-0 gap-1 rounded-control border px-2 text-micro shadow-none hover:border-border"
const recoveryChipCls = cn(
  errorChipCls,
  "shrink-0 border-border-subtle bg-surface-sunken text-foreground hover:bg-state-hover"
)
const supportChipCls = cn(
  errorChipCls,
  "shrink border-border-subtle bg-surface-sunken text-foreground hover:bg-state-hover"
)

/**
 * Copy text that is still being produced.
 *
 * `clipboard.writeText` needs the click's transient activation, which expires
 * while a slow diagnostic collection is still running — the exact case a
 * hover-started prefetch does not cover, because a fast click can land before
 * it resolves. `clipboard.write` takes a *promise* of the data instead, so the
 * write is claimed inside the click and settled whenever the bundle arrives.
 *
 * `writeText` remains the fallback for engines without `ClipboardItem`, where
 * the old race is still the best available behavior and a lost activation
 * surfaces as the copy-failed toast rather than a silent no-op.
 */
const writeDiagnosticsToClipboard = async (
  text: Promise<string>
): Promise<void> => {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": text.then(
            (value) => new Blob([value], { type: "text/plain" })
          )
        })
      ])
      return
    } catch {
      /**
       * Feature-detecting `ClipboardItem` does not prove the engine honors a
       * promise as item data. Where it refuses, the old race is still better
       * than a button that reports failure for a bundle we are holding.
       */
    }
  }
  await navigator.clipboard.writeText(await text)
}

const requestCompact = () => chatInputStore.setState({ compactRequested: true })

export const ChatErrorReportAction = ({
  msg,
  sessionId,
  onRetry,
  onContinue,
  showSupportTools = true,
  canCompact = true
}: {
  msg: ChatMessage
  sessionId?: string
  onRetry?: () => void
  /** Present only when the answer kept partial text and is the latest turn. */
  onContinue?: () => void
  /**
   * Diagnostics, issue drafting and the incident code. Only the latest failed
   * reply carries them: older failures are history, and each repeating the
   * tooling turned a long chat into a wall of bug-report buttons.
   */
  showSupportTools?: boolean
  /** False for a first question, which has no conversation to shorten. */
  canCompact?: boolean
}) => {
  const { t } = useTranslation()
  const modelMenu = useContext(ChatModelMenuContext)
  const now = useNow(1_000)
  const { toast } = useToast()
  const [preparing, setPreparing] = useState(false)
  const [diagnosticsPreparing, setDiagnosticsPreparing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const diagnosticsPromise = useRef<
    Promise<DiagnosticsGetBundleResult["bundle"] | undefined> | undefined
  >(undefined)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
    },
    []
  )

  /**
   * Collect the support bundle once per mounted error bubble.
   *
   * Deliberately not started on mount. The bundle runs the whole diagnostic
   * suite behind it — a storage write probe, a SQLite transaction, message and
   * vector counts, and a provider catalog request — and this component mounts
   * for every failed message, on every sidepanel open and on every pass of the
   * virtualized list. That is a lot of work, some of it over the network, for a
   * button most sessions never press.
   */
  const loadDiagnostics = useCallback(() => {
    diagnosticsPromise.current ??= extensionRpcClient
      .call(RpcMethod.DiagnosticsGetBundle, { sessionId })
      .then(({ bundle }) => bundle)
      .catch(() => undefined)
    return diagnosticsPromise.current
  }, [sessionId])

  /**
   * Start collecting when the pointer or focus arrives, so the click itself
   * usually has the bundle already. `clipboard.writeText` needs the click's
   * transient activation, which a slow collection started on click could
   * outlive.
   */
  const prefetchDiagnostics = useCallback(() => {
    if (diagnosticsPromise.current) return
    void loadDiagnostics()
  }, [loadDiagnostics])

  /**
   * Read the enabled flag from provider config. A successful `listModels` used
   * to stand in for it, which is not the same claim: discovery is run with
   * `enabledOnly: false`, so it succeeds against a *disabled* provider and the
   * report then asserted "enabled: yes" while the diagnostics line right below
   * it read `disabled`.
   */
  const readProviderEnabled = async (
    providerId: string
  ): Promise<boolean | undefined> => {
    try {
      const { providers } = await extensionRpcClient.call(
        RpcMethod.ProvidersList,
        {}
      )
      return providers.find((provider) => provider.id === providerId)?.enabled
    } catch {
      return undefined
    }
  }

  const openIssue = async () => {
    setPreparing(true)
    try {
      const providerId = msg.error?.providerId
      const checks: SafeErrorChecks = {
        providerEnabled:
          msg.error?.code === "OLC-PROVIDER-DISABLED"
            ? false
            : providerId
              ? await readProviderEnabled(providerId)
              : undefined,
        baseUrlValid: msg.error?.baseUrl
          ? Boolean(sanitizeProviderBaseUrl(msg.error.baseUrl))
          : undefined
      }
      if (providerId && msg.error?.code !== "OLC-PROVIDER-DISABLED") {
        const startedAt = performance.now()
        try {
          const result = await extensionRpcClient.call(
            RpcMethod.ProvidersListModels,
            {
              providerId,
              enabledOnly: false
            }
          )
          checks.latencyMs = Math.max(0, performance.now() - startedAt)
          /*
           * Reachability comes from the connection check, not from this list.
           * A returned model list proves nothing on its own: the ids the user
           * declared fill it whether or not anything answered, and a provider
           * that already told us it has no catalog is not asked again, so the
           * list can arrive without a single request leaving the browser.
           *
           * The stored check reports `reachable` only for a catalog that
           * actually answered, and it never sends a chat request — this is a
           * support report, not a licence to spend inference. When it comes
           * back unreachable, all that says is "nothing was contacted", which
           * a mistyped base URL and a working chat-only gateway produce alike,
           * so the report says "not checked" instead of guessing.
           */
          try {
            const connection = await extensionRpcClient.call(
              RpcMethod.ProvidersTestConnection,
              { target: "stored", providerId }
            )
            checks.providerReachable = connection.reachable ? true : undefined
          } catch (error) {
            /**
             * A refused key is an answer: the provider was reached, and the
             * report's error line already says what it refused.
             */
            checks.providerReachable =
              isAppError(error) &&
              (Boolean(
                error.messageKey?.startsWith("chat.errors.provider_auth")
              ) ||
                error.messageKey === "chat.errors.provider_forbidden")
          }
          if (msg.error?.model) {
            checks.selectedModelFound = result.models.some(
              (model) =>
                model.name === msg.error?.model ||
                model.model === msg.error?.model
            )
          }
        } catch {
          /**
           * Kept on the failure path on purpose — an instant refusal and a
           * 30 s timeout are different bugs. The draft labels it as time to
           * failure so it cannot be misread as a successful round trip.
           */
          checks.latencyMs = Math.max(0, performance.now() - startedAt)
          checks.providerReachable = false
        }
      }
      const bundle = await loadDiagnostics()
      openExternalUrl(buildChatMessageErrorReportUrl(msg, bundle, checks))
    } catch {
      openExternalUrl(buildChatMessageErrorReportUrl(msg))
    } finally {
      setPreparing(false)
    }
  }

  const recoveryContext: ErrorRecoveryContext = {
    error: msg.error ?? {},
    retry: onRetry,
    continueTurn: onContinue,
    openModelMenu: modelMenu?.openModelMenu,
    compact: showSupportTools && canCompact ? requestCompact : undefined,
    ageMs: msg.timestamp ? Math.max(0, now - msg.timestamp) : 0,
    openSettings: (focusId, providerId) =>
      void openSettingsFocus(focusId, { providerId })
  }
  const recoveries = resolveErrorRecoveryActions(recoveryContext)
  const cooldownRemainingMs = useRecoveryCooldown(
    recoveries
      .map((action) => action.cooldownMs?.(recoveryContext))
      .find((cooldown) => cooldown !== undefined),
    msg.timestamp
  )
  const cooldownSeconds = Math.ceil(cooldownRemainingMs / 1000)

  const runRecovery = async (action: ErrorRecoveryAction) => {
    setRecoveryBusy(true)
    try {
      await action.run(recoveryContext)
      if (action.retryAfterRun) recoveryContext.retry?.()
    } catch (error) {
      logger.error("Error recovery action failed", "ChatErrorReportAction", {
        actionId: action.id,
        error
      })
      toast({
        variant: "destructive",
        title: t("chat.errors.recovery_failed_title"),
        description: t("chat.errors.recovery_failed_description")
      })
    } finally {
      setRecoveryBusy(false)
    }
  }

  const copyDiagnostics = async () => {
    setDiagnosticsPreparing(true)
    try {
      await writeDiagnosticsToClipboard(
        loadDiagnostics().then((bundle) => {
          if (!bundle) throw new Error("Diagnostic bundle unavailable")
          return JSON.stringify(bundle, null, 2)
        })
      )
      setCopied(true)
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 1500)
    } catch (error) {
      logger.error("Diagnostic report copy failed", "ChatErrorReportAction", {
        error
      })
      /**
       * Clipboard writes fail on an unfocused document, which otherwise looks
       * exactly like a dead button.
       */
      toast({
        variant: "destructive",
        title: t("chat.errors.diagnostics_copy_failed_title"),
        description: t("chat.errors.diagnostics_copy_failed_description")
      })
    } finally {
      setDiagnosticsPreparing(false)
    }
  }

  return (
    <div className="mt-1.5 w-full max-w-full px-2 @sm:max-w-2xl">
      <div className="flex w-full flex-wrap items-center gap-1">
        {recoveries.map((recovery) => {
          const cooling =
            cooldownSeconds > 0 &&
            recovery.cooldownMs?.(recoveryContext) !== undefined
          return (
            <Button
              key={recovery.id}
              type="button"
              variant="ghost"
              size="sm"
              className={recoveryChipCls}
              disabled={recoveryBusy || cooling}
              onClick={() => void runRecovery(recovery)}>
              {recoveryBusy ? (
                <Loader2 className="icon-xs shrink-0 animate-spin" />
              ) : (
                <recovery.icon className="icon-xs shrink-0" />
              )}
              <span className="truncate">
                {cooling
                  ? t("chat.errors.retry_in", { seconds: cooldownSeconds })
                  : t(
                      recoveryBusy && recovery.busyLabelKey
                        ? recovery.busyLabelKey
                        : recovery.labelKey,
                      recovery.labelParams?.(recoveryContext)
                    )}
              </span>
            </Button>
          )
        })}
        {showSupportTools && (
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              supportChipCls,
              "border-transparent bg-transparent text-muted-foreground hover:bg-state-hover hover:text-foreground"
            )}
            aria-expanded={helpOpen}
            onPointerEnter={prefetchDiagnostics}
            onFocus={prefetchDiagnostics}
            onClick={() => setHelpOpen((open) => !open)}>
            <ChevronDown
              className={cn(
                "icon-xs shrink-0 transition-transform",
                helpOpen && "rotate-180"
              )}
            />
            <span className="truncate">{t("chat.errors.more_help")}</span>
          </Button>
        )}
      </div>

      {showSupportTools && helpOpen && (
        <div className="mt-1 flex w-full flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className={supportChipCls}
            disabled={diagnosticsPreparing}
            onPointerEnter={prefetchDiagnostics}
            onFocus={prefetchDiagnostics}
            onClick={() => void copyDiagnostics()}>
            {diagnosticsPreparing ? (
              <Loader2 className="icon-xs shrink-0 animate-spin" />
            ) : copied ? (
              <Check className="icon-xs shrink-0 text-status-success-text" />
            ) : (
              <Copy className="icon-xs shrink-0" />
            )}
            <span className="truncate">
              {copied
                ? t("chat.errors.diagnostics_copied")
                : t("chat.errors.copy_diagnostics")}
            </span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              supportChipCls,
              "border-border-subtle bg-transparent text-muted-foreground hover:bg-state-hover hover:text-foreground"
            )}
            disabled={preparing}
            onPointerEnter={prefetchDiagnostics}
            onFocus={prefetchDiagnostics}
            onClick={() => void openIssue()}>
            {preparing ? (
              <Loader2 className="icon-xs shrink-0 animate-spin" />
            ) : (
              <Bug className="icon-xs shrink-0" />
            )}
            <span className="truncate">
              {preparing
                ? t("chat.errors.preparing_issue")
                : t("chat.errors.open_issue")}
            </span>
          </Button>
        </div>
      )}

      {/* The copied state is otherwise only an icon swap, which announces
          nothing to a screen reader. */}
      <span aria-live="polite" className="sr-only">
        {copied ? t("chat.errors.diagnostics_copied") : ""}
      </span>

      {showSupportTools && helpOpen && (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-micro text-foreground-tertiary">
          <span>{t("chat.errors.issue_draft_notice")}</span>
          {msg.error?.code && (
            <code className="select-all font-mono text-micro tracking-tight text-foreground-tertiary">
              {msg.error.code}
              {msg.error.incidentId ? ` · ${msg.error.incidentId}` : ""}
            </code>
          )}
        </div>
      )}
    </div>
  )
}
