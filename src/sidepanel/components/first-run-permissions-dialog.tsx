import { RpcMethod } from "@ollama-client/contracts/rpc"
import {
  ArrowLeft,
  Bot,
  CircleCheck,
  Globe,
  Loader2,
  Server,
  ShieldCheck,
  TriangleAlert
} from "lucide-react"
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { usePendingChatSend } from "@/features/chat/stores/chat-input-store"
import {
  AddProviderDialog,
  type AddProviderDialogProps
} from "@/features/model/components/add-provider-dialog"
import { ModelPullInline } from "@/features/model/components/model-pull-inline"
import { OllamaInstallLink } from "@/features/model/components/ollama-install-link"
import { OllamaOriginsCommand } from "@/features/model/components/ollama-origins-command"
import { OllamaRemoteHostCommand } from "@/features/model/components/ollama-remote-host-command"
import { useChatSessions } from "@/features/sessions/stores/chat-session-store"
import { useToast } from "@/hooks/use-toast"
import { openOptionsInTab, runtime } from "@/lib/browser-api"
import { DEFAULT_PROVIDER_ID } from "@/lib/constants"
import { chatModelsOnly } from "@/lib/onboarding/chat-models"
import { describeConnectionOutcome } from "@/lib/onboarding/connection-outcome"
import {
  isOriginsFixMessageKey,
  isUnreachableMessageKey
} from "@/lib/onboarding/provider-connection"
import { pickStartingModel } from "@/lib/onboarding/starting-model"
import {
  getOnboardingState,
  type OnboardingStage,
  selectOnboardingModel,
  selectOnboardingProvider,
  skipOnboarding,
  updateOnboardingState,
  watchOnboardingState
} from "@/lib/onboarding/state"
import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import {
  configuredEndpoint,
  providerEndpointScope as providerScope
} from "@/lib/providers/base-url"
import type { EndpointScope } from "@/lib/providers/endpoint-scope"
import {
  readSelectedModelRef,
  saveSelectedModelRef
} from "@/lib/providers/selected-model"
import { ProviderId, ProviderStorageKey } from "@/lib/providers/types"
import { watchPortableOverflow } from "@/lib/storage/portable-overflow"
import { extensionRpcClient } from "@/protocol/extension-client"

const STAGES: OnboardingStage[] = [
  "privacy",
  "provider-choice",
  "provider-connection",
  "model-choice",
  "test-chat"
]

const BrowserBuiltInCard = lazy(async () => ({
  default: (await import("@/features/model/components/browser-built-in-card"))
    .BrowserBuiltInCard
}))

/**
 * The stages one run actually shows. A working local Ollama with a model is
 * finished from the first screen in one click, so the run is that screen alone
 * and carries no step counter; choosing another model or provider is the full
 * flow, counted as such.
 */
export const onboardingStagesFor = (
  autoDetected: boolean
): OnboardingStage[] => (autoDetected ? ["privacy"] : STAGES)

const destinationLabel = {
  loopback: "onboarding.provider.local",
  "local-network": "onboarding.provider.local_network",
  remote: "onboarding.provider.remote",
  invalid: "settings.providers.add.url_invalid"
} satisfies Record<EndpointScope, string>

const ProviderDestination = ({
  provider
}: {
  provider: PublicProviderConfig
}) => {
  const { t } = useTranslation()
  const scope = providerScope(provider)
  return (
    <span className="block break-all text-micro text-muted-foreground">
      {t(destinationLabel[scope])}
      {scope !== "invalid" &&
        provider.id !== ProviderId.BROWSER &&
        configuredEndpoint(provider) && (
          <> · {new URL(configuredEndpoint(provider)!).origin}</>
        )}
      {scope !== "loopback" && provider.hasApiKey && (
        <> · {t("onboarding.provider.key_configured")}</>
      )}
    </span>
  )
}

const modelActionKey = (verified: boolean) =>
  verified ? "onboarding.model.use" : "onboarding.model.use_unverified"

const hasSelectedModel = (
  models: ProvidersListModelsResult["models"],
  providerId: string | undefined,
  modelId: string
) =>
  models.some(
    (model) => model.name === modelId && model.providerId === providerId
  )

const ModelSelect = ({
  models,
  value,
  onChange
}: {
  models: ProvidersListModelsResult["models"]
  value: string
  onChange: (name: string) => void
}) => {
  const { t } = useTranslation()
  return (
    <Select value={value} onValueChange={(next) => onChange(next ?? "")}>
      <SelectTrigger
        className="w-full"
        aria-label={t("onboarding.model.title")}>
        <SelectValue placeholder={t("onboarding.model.placeholder")} />
      </SelectTrigger>
      <SelectContent>
        {models.map((model) => (
          <SelectItem
            key={`${model.providerId}:${model.name}`}
            value={model.name}>
            {model.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const ModelConnectionNotice = ({
  verified,
  failed,
  provider
}: {
  verified: boolean
  failed: boolean
  provider: string
}) => {
  const { t } = useTranslation()
  return (
    <>
      {!verified && (
        <p
          aria-live="polite"
          className="rounded-control bg-tint-warning p-2 text-xs">
          {t("onboarding.provider.unverified")}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {t("onboarding.provider.connection_failed", { provider })}
        </p>
      )}
    </>
  )
}

/**
 * Onboarding opens on its own, not from a control, so closing it would hand
 * focus back to `<body>` and leave a keyboard user nowhere. The composer is
 * where the next action is; before a chat exists, the panel's first control.
 */
const onboardingFinalFocus = (): HTMLElement | boolean =>
  document.getElementById("chat-input-textarea") ??
  document.querySelector<HTMLElement>(
    "#app button:not([disabled]), #app a[href]"
  ) ??
  true

export const FirstRunPermissionsDialog = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { queueChatSend } = usePendingChatSend()
  const { createSession, setCurrentSessionId } = useChatSessions(false)
  const [open, setOpen] = useState(false)
  const [stage, setStage] = useState<OnboardingStage>("privacy")
  const heading = useRef<HTMLHeadingElement>(null)
  const previousStep = useRef<OnboardingStage | null>(null)
  useEffect(() => {
    if (open && previousStep.current && previousStep.current !== stage)
      heading.current?.focus()
    previousStep.current = open ? stage : null
  }, [open, stage])
  const [providers, setProviders] = useState<PublicProviderConfig[]>([])
  const [providerId, setProviderId] = useState<string>()
  const [models, setModels] = useState<ProvidersListModelsResult["models"]>([])
  const [modelId, setModelId] = useState("")
  const [testSessionId, setTestSessionId] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [connectionVerified, setConnectionVerified] = useState(false)
  const [addProviderOpen, setAddProviderOpen] = useState(false)
  const [connectionError, setConnectionError] = useState<{
    messageKey?: string
    messageParams?: Record<string, string | number | boolean>
    fallback: string
  }>()
  const [loadError, setLoadError] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  /**
   * A local Ollama that answered with at least one chat model on first open.
   * Only found from a fresh start; a resumed run keeps the stage it was on.
   */
  const [detected, setDetected] = useState<{
    providerId: string
    models: ProvidersListModelsResult["models"]
    /** The model the one-click path starts with. */
    start: ProvidersListModelsResult["models"][number]
  } | null>(null)
  const [chooseManually, setChooseManually] = useState(false)
  /**
   * Bumped when the user dismisses the dialog. A load still in flight belongs
   * to the generation it started in, so its late failure cannot reopen a
   * dialog the user already closed.
   */
  const loadGeneration = useRef(0)
  const providerRevision = useRef(0)
  /**
   * Set once the user moves off the first screen. Detection that answers
   * after that would swap the flow they are in for the one-screen shortcut.
   */
  const navigated = useRef(false)
  const stages = onboardingStagesFor(Boolean(detected) && !chooseManually)
  const selectedProvider = useMemo(
    () => providers.find((provider) => provider.id === providerId),
    [providerId, providers]
  )
  const providerName = selectedProvider?.name ?? providerId ?? ""
  const selectedScope = providerScope(selectedProvider)
  /** The provider the one-screen path can start with right now. */
  const ready = chooseManually
    ? undefined
    : providers.find((provider) => provider.id === detected?.providerId)

  const detectOllama = useCallback(
    async (list: PublicProviderConfig[], isActive: () => boolean) => {
      const loopbackOllamas = list.filter(
        (provider) =>
          provider.type === "ollama" && providerScope(provider) === "loopback"
      )
      const ollama =
        loopbackOllamas.find(
          (provider) => provider.id === DEFAULT_PROVIDER_ID
        ) ?? loopbackOllamas[0]
      if (!ollama) return
      try {
        const verdict = await extensionRpcClient.call(
          RpcMethod.ProvidersTestConnection,
          {
            target: "stored",
            providerId: ollama.id,
            expectedEndpoint: configuredEndpoint(ollama)
          }
        )
        if (!verdict.reachable || !isActive()) return
        const result = await extensionRpcClient.call(
          RpcMethod.ProvidersListModels,
          {
            providerId: ollama.id,
            expectedEndpoint: configuredEndpoint(ollama)
          }
        )
        const available = chatModelsOnly(result.models)
        const [previous, loaded] = await Promise.all([
          readSelectedModelRef().catch(() => null),
          extensionRpcClient
            .call(RpcMethod.ModelsListLoaded, { providerId: ollama.id })
            .then((reply) => reply.models.map((model) => model.name))
            .catch(() => [])
        ])
        const start = pickStartingModel(available, previous, loaded)
        if (start && isActive()) {
          setDetected({ providerId: ollama.id, models: available, start })
        }
      } catch {
        /** A server that is not there is the normal path; the connection step explains it. */
      }
    },
    []
  )

  useEffect(() => {
    let active = true
    const generation = loadGeneration.current
    const revision = providerRevision.current
    const isActive = () =>
      active &&
      generation === loadGeneration.current &&
      revision === providerRevision.current
    const load = async () => {
      try {
        const state = await getOnboardingState()
        if (!isActive()) return
        setLoadError(false)
        setProviderId(state.providerId)
        setModelId(state.modelRef?.modelId ?? "")
        setTestSessionId(state.testSessionId)
        setStage(state.stage)
        if (state.stage === "complete") return
        setOpen(true)
        const result = await extensionRpcClient.call(
          RpcMethod.ProvidersList,
          {}
        )
        if (!isActive()) return
        setProviders(result.providers)
        const savedProvider = result.providers.find(
          (provider) => provider.id === state.providerId
        )
        if (
          state.stage === "model-choice" &&
          savedProvider &&
          providerScope(savedProvider) === "loopback"
        ) {
          const modelResult = await extensionRpcClient.call(
            RpcMethod.ProvidersListModels,
            {
              providerId: savedProvider.id,
              expectedEndpoint: configuredEndpoint(savedProvider)
            }
          )
          if (isActive()) setModels(chatModelsOnly(modelResult.models))
        }
        if (state.stage === "privacy" && !state.providerId) {
          await detectOllama(
            result.providers,
            () => isActive() && !navigated.current
          )
        }
      } catch {
        if (isActive()) {
          setOpen(true)
          setLoadError(true)
        }
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [detectOllama, loadAttempt])

  useEffect(() => {
    if (!open) return
    const invalidate = () => ++providerRevision.current
    const refresh = async () => {
      const pending = invalidate()
      setConnectionVerified(false)
      setModels([])
      setModelId("")
      setDetected(null)
      try {
        const result = await extensionRpcClient.call(
          RpcMethod.ProvidersList,
          {}
        )
        if (pending === providerRevision.current) {
          setProviders(result.providers)
        }
      } catch {
        if (pending === providerRevision.current) setLoadError(true)
      }
    }
    const watch = { [ProviderStorageKey.CONFIG]: refresh }
    plasmoSyncStorage.watch(watch)
    const stopOverflowWatch = watchPortableOverflow(
      ProviderStorageKey.CONFIG,
      refresh
    )
    return () => {
      invalidate()
      stopOverflowWatch()
      plasmoSyncStorage.unwatch(watch)
    }
  }, [open])

  /**
   * Setup resumed from elsewhere — the options page, or the status card —
   * reopens a dialog the user had dismissed. Only while closed: the dialog's
   * own stage writes land here too and must not reload what they just set.
   */
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])
  useEffect(
    () =>
      watchOnboardingState(() => {
        if (openRef.current) return
        navigated.current = false
        setDetected(null)
        setChooseManually(false)
        setLoadAttempt((attempt) => attempt + 1)
      }),
    []
  )

  const reportSaveError = () =>
    toast({ variant: "destructive", title: t("onboarding.save_error") })

  const persistStage = async (next: OnboardingStage) => {
    navigated.current = true
    setStage(next)
    await updateOnboardingState({ stage: next }).catch(reportSaveError)
  }

  const chooseProvider = async (chosen: PublicProviderConfig) => {
    const { id } = chosen
    navigated.current = true
    setProviderId(id)
    setModelId("")
    setModels([])
    setConnectionVerified(false)
    setConnectionError(undefined)
    try {
      await selectOnboardingProvider(id)
    } catch {
      reportSaveError()
      return
    }
    setStage("provider-connection")
    if (providerScope(chosen) === "loopback") void testConnection(chosen)
  }

  const testConnection = async (config = selectedProvider) => {
    if (!config || providerScope(config) === "invalid") return
    const revision = providerRevision.current
    const target = config.id
    const expectedEndpoint = configuredEndpoint(config)
    setBusy(true)
    setConnectionVerified(false)
    setConnectionError(undefined)
    try {
      const verdict = await extensionRpcClient.call(
        RpcMethod.ProvidersTestConnection,
        {
          target: "stored",
          providerId: target,
          expectedEndpoint
        }
      )
      if (revision !== providerRevision.current) return
      const result = await extensionRpcClient.call(
        RpcMethod.ProvidersListModels,
        { providerId: target, expectedEndpoint }
      )
      if (revision !== providerRevision.current) return
      const available = chatModelsOnly(result.models)
      setModels(available)
      setModelId((current) =>
        available.some((model) => model.name === current)
          ? current
          : verdict.reachable
            ? (available[0]?.name ?? "")
            : ""
      )
      setConnectionVerified(verdict.reachable)
      await persistStage("model-choice")
    } catch (error) {
      if (revision !== providerRevision.current) return
      setModels([])
      setModelId("")
      const safeError = error as {
        messageKey?: string
        messageParams?: Record<string, string | number | boolean>
        userMessage?: string
      }
      setConnectionError({
        messageKey: safeError.messageKey,
        messageParams: safeError.messageParams,
        fallback:
          safeError.userMessage ??
          t("onboarding.provider.connection_failed", { provider: providerName })
      })
    } finally {
      setBusy(false)
    }
  }

  /** Make this the chat model: enable its provider, then record the choice. */
  const commitModel = async (
    targetProviderId: string,
    targetModelId: string
  ) => {
    await extensionRpcClient.call(RpcMethod.ProvidersSetEnabled, {
      providerId: targetProviderId,
      enabled: true
    })
    const ref = { providerId: targetProviderId, modelId: targetModelId }
    await saveSelectedModelRef(ref)
    await selectOnboardingModel(ref)
  }

  const chooseModel = async () => {
    if (busy || !providerId || !hasSelectedModel(models, providerId, modelId))
      return
    setBusy(true)
    try {
      await commitModel(providerId, modelId)
      setStage("test-chat")
    } catch {
      toast({
        variant: "destructive",
        title: t("onboarding.model.use_failed")
      })
    } finally {
      setBusy(false)
    }
  }

  const closeAndSkip = async () => {
    if (busy || addProviderOpen) return
    loadGeneration.current += 1
    setBusy(true)
    try {
      await skipOnboarding()
    } catch {
      reportSaveError()
    } finally {
      setOpen(false)
      setBusy(false)
    }
  }

  const openTestChat = async () => {
    let sessionId = testSessionId
    if (sessionId) {
      setCurrentSessionId(sessionId)
    } else {
      sessionId = await createSession()
      setTestSessionId(sessionId)
      await updateOnboardingState({ testSessionId: sessionId })
    }
    queueChatSend(t("onboarding.test_chat.prompt"))
    loadGeneration.current += 1
    setOpen(false)
  }

  /**
   * The one-click path for a detected Ollama: record it and its first model
   * as the choice, then open the test chat — the same writes the step-by-step
   * flow makes, in one gesture.
   */
  const startWithDetected = async () => {
    const first = detected?.start
    if (busy || !detected || !first) return
    setBusy(true)
    try {
      await selectOnboardingProvider(detected.providerId)
      await commitModel(detected.providerId, first.name)
      setProviderId(detected.providerId)
      setModelId(first.name)
      await openTestChat()
    } catch {
      toast({
        variant: "destructive",
        title: t("onboarding.model.use_failed")
      })
    } finally {
      setBusy(false)
    }
  }

  const openProviderSetup = () => {
    void openOptionsInTab(
      runtime.getURL("options.html?tab=models&focus=provider-settings")
    )
  }

  const addProvider: AddProviderDialogProps["onAdd"] = async (provider) => {
    try {
      const result = await extensionRpcClient.call(RpcMethod.ProvidersUpsert, {
        target: "new",
        provider
      })
      setProviders((current) => [...current, result.provider])
      await chooseProvider(result.provider)
      return true
    } catch (error) {
      const safeError = error as { userMessage?: string }
      toast({
        title: t("settings.providers.add.failed_title"),
        description: safeError.userMessage ?? t("errors.rpc.provider_failed"),
        variant: "destructive"
      })
      return false
    }
  }

  const goBack = async () => {
    const index = stages.indexOf(stage)
    const next = stages[Math.max(0, index - 1)]
    await persistStage(next)
  }

  const noModelsOutcome = describeConnectionOutcome({
    modelCount: 0,
    isOllama: selectedProvider?.type === "ollama"
  })
  const stepIndex = Math.max(1, stages.indexOf(stage) + 1)
  const Icon =
    stage === "privacy"
      ? ShieldCheck
      : stage === "provider-choice"
        ? Bot
        : stage === "provider-connection"
          ? Server
          : CircleCheck

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            /**
             * Closing is a decision, not a postponement: without recording it
             * the dialog came back on every panel open. A close that lands
             * while a step is working or the nested add-provider dialog is up
             * is not one.
             */
            void closeAndSkip()
            return
          }
          setOpen(next)
        }}>
        <DialogContent finalFocus={onboardingFinalFocus}>
          <DialogHeader>
            {/* The close button sits in the corner, over the row's end. */}
            <div className="flex items-center justify-between pr-6">
              <div className="flex size-9 items-center justify-center rounded-control bg-app-primary-soft text-primary">
                <Icon className="icon-md" />
              </div>
              <div className="flex items-center gap-2">
                {stages.length > 1 && (
                  <span className="text-xs text-muted-foreground">
                    {t("onboarding.step", {
                      current: stepIndex,
                      total: stages.length
                    })}
                  </span>
                )}
                {/* Skipping is offered in the same place on every stage, away
                    from the stage's own buttons, so it is never the fourth
                    button in a crowded footer. */}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={closeAndSkip}>
                  {t("onboarding.provider.skip")}
                </Button>
              </div>
            </div>

            {loadError && (
              <div
                role="alert"
                className="space-y-2 rounded-control bg-tint-danger p-2 text-xs text-destructive">
                <div className="flex gap-2">
                  <TriangleAlert className="icon-sm shrink-0" />
                  {t("onboarding.load_error.message")}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
                  {t("common.actions.retry")}
                </Button>
              </div>
            )}

            {stage === "privacy" && ready && detected && (
              <>
                <DialogTitle ref={heading} tabIndex={-1}>
                  {t("onboarding.auto.title", { provider: ready.name })}
                </DialogTitle>
                <DialogDescription>
                  {t("onboarding.permissions.privacy")}
                </DialogDescription>
                {detected.models.length > 1 && (
                  <ModelSelect
                    models={detected.models}
                    value={detected.start.name}
                    onChange={(name) => {
                      const start = detected.models.find(
                        (model) => model.name === name
                      )
                      if (start) setDetected({ ...detected, start })
                    }}
                  />
                )}
                <ProviderDestination provider={ready} />
              </>
            )}

            {stage === "privacy" && !(ready && detected) && (
              <>
                <DialogTitle ref={heading} tabIndex={-1}>
                  {t("onboarding.privacy.title")}
                </DialogTitle>
                <DialogDescription>
                  {t("onboarding.privacy.description")}
                </DialogDescription>
                <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                  <li>{t("onboarding.privacy.local_storage")}</li>
                  <li>{t("onboarding.privacy.no_telemetry")}</li>
                  <li>{t("onboarding.privacy.remote_policy")}</li>
                  <li>{t("onboarding.privacy.permissions_jit")}</li>
                </ul>
              </>
            )}

            {stage === "provider-choice" && (
              <>
                <DialogTitle ref={heading} tabIndex={-1}>
                  {t("onboarding.provider.choose_title")}
                </DialogTitle>
                <DialogDescription>
                  {t("onboarding.provider.choose_description")}
                </DialogDescription>
                {/* Needs no server; it shows only where the browser has a model. */}
                <Suspense fallback={null}>
                  <BrowserBuiltInCard />
                </Suspense>
                <div className="@container">
                  <div className="grid max-h-72 gap-2 overflow-y-auto pt-2 @sm:grid-cols-2">
                    {providers.map((provider) => {
                      const ProviderIcon =
                        providerScope(provider) === "remote" ? Globe : Server
                      return (
                        <button
                          type="button"
                          key={provider.id}
                          className="rounded-control border p-3 text-left hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => void chooseProvider(provider)}>
                          <div className="flex items-center gap-2 font-medium">
                            <ProviderIcon className="icon-sm" />
                            {provider.name}
                          </div>
                          <ProviderDestination provider={provider} />
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      className="rounded-control border border-dashed border-stroke-control p-3 text-left hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setAddProviderOpen(true)}>
                      <div className="flex items-center gap-2 font-medium">
                        <Globe className="icon-sm" />
                        {t("settings.providers.add.title")}
                      </div>
                      <div className="mt-1 text-micro text-muted-foreground">
                        {t("settings.providers.add.description")}
                      </div>
                    </button>
                  </div>
                </div>
              </>
            )}

            {stage === "provider-connection" && (
              <>
                <DialogTitle ref={heading} tabIndex={-1}>
                  {t("onboarding.provider.connect_title")}
                </DialogTitle>
                <DialogDescription>
                  {t("onboarding.provider.connect_description", {
                    provider: selectedProvider?.name ?? providerId
                  })}
                </DialogDescription>
                {selectedProvider && (
                  <ProviderDestination provider={selectedProvider} />
                )}
                {(selectedScope === "remote" ||
                  selectedScope === "local-network") && (
                  <div className="rounded-control bg-tint-warning p-2 text-xs text-foreground">
                    {t(
                      selectedScope === "remote"
                        ? "onboarding.provider.remote_disclosure"
                        : "onboarding.provider.local_network_disclosure"
                    )}
                  </div>
                )}
                {connectionError && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-control bg-tint-danger p-2 text-xs text-destructive">
                    <div className="flex gap-2">
                      <TriangleAlert className="icon-sm shrink-0" />
                      {connectionError.messageKey
                        ? t(connectionError.messageKey, {
                            provider: providerName,
                            ...connectionError.messageParams
                          })
                        : connectionError.fallback}
                    </div>
                    {isOriginsFixMessageKey(connectionError.messageKey) && (
                      <OllamaOriginsCommand />
                    )}
                    {selectedProvider?.type === "ollama" &&
                      (!connectionError.messageKey ||
                        isUnreachableMessageKey(connectionError.messageKey)) &&
                      (providerScope(selectedProvider) === "loopback" ? (
                        <OllamaInstallLink />
                      ) : (
                        <OllamaRemoteHostCommand />
                      ))}
                  </div>
                )}
              </>
            )}

            {stage === "model-choice" && (
              <>
                <DialogTitle ref={heading} tabIndex={-1}>
                  {t("onboarding.model.title")}
                </DialogTitle>
                <DialogDescription>
                  {t("onboarding.model.description")}
                </DialogDescription>
                {selectedProvider && (
                  <ProviderDestination provider={selectedProvider} />
                )}
                <ModelConnectionNotice
                  verified={connectionVerified}
                  failed={Boolean(connectionError)}
                  provider={providerName}
                />
                {models.length === 0 ? (
                  <div className="space-y-3 rounded-control bg-tint-warning p-2 text-xs">
                    {connectionVerified ? (
                      <>
                        <p className="font-medium">
                          {t(noModelsOutcome.titleKey)}
                        </p>
                        <p>{t(noModelsOutcome.detailKey)}</p>
                      </>
                    ) : (
                      <p>{t("onboarding.model.none_unverified")}</p>
                    )}
                    {connectionVerified &&
                      selectedProvider?.type === "ollama" && (
                        <ModelPullInline
                          providerId={selectedProvider.id}
                          onPulled={(_model, pulledProviderId) => {
                            if (pulledProviderId === providerId) {
                              void testConnection(selectedProvider)
                            }
                          }}
                        />
                      )}
                  </div>
                ) : (
                  <ModelSelect
                    models={models}
                    value={modelId}
                    onChange={setModelId}
                  />
                )}
                <Button
                  type="button"
                  variant="link"
                  className="h-auto self-start px-0 text-xs"
                  disabled={busy}
                  onClick={openProviderSetup}>
                  {t("onboarding.provider.open_setup")}
                </Button>
              </>
            )}

            {stage === "test-chat" && (
              <>
                <DialogTitle ref={heading} tabIndex={-1}>
                  {t("onboarding.test_chat.title")}
                </DialogTitle>
                <DialogDescription>
                  {t("onboarding.test_chat.description")}
                </DialogDescription>
                <div className="select-all rounded-control bg-muted p-3 text-xs">
                  {t("onboarding.test_chat.prompt")}
                </div>
                {selectedProvider && (
                  <ProviderDestination provider={selectedProvider} />
                )}
                {(selectedScope === "remote" ||
                  selectedScope === "local-network") && (
                  <div className="rounded-control bg-tint-warning p-2 text-xs">
                    {t(
                      selectedScope === "remote"
                        ? "onboarding.test_chat.cost"
                        : "settings.providers.add.local_network_notice"
                    )}
                  </div>
                )}
              </>
            )}
          </DialogHeader>

          <DialogFooter>
            {stage !== "privacy" && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => void goBack()}>
                <ArrowLeft className="icon-sm" />
                {t("common.actions.back")}
              </Button>
            )}
            {stage === "privacy" && ready && detected && (
              <>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setChooseManually(true)
                    void persistStage("provider-choice")
                  }}>
                  {t("onboarding.auto.choose_other")}
                </Button>
                <Button
                  className="max-w-full"
                  disabled={busy}
                  onClick={() => void startWithDetected()}>
                  {busy && <Loader2 className="icon-sm animate-spin" />}
                  <span className="truncate">
                    {t("onboarding.auto.start", {
                      model: detected.start.name
                    })}
                  </span>
                </Button>
              </>
            )}
            {stage === "privacy" && !(ready && detected) && (
              <Button onClick={() => void persistStage("provider-choice")}>
                {t("onboarding.continue")}
              </Button>
            )}
            {stage === "provider-connection" && (
              <>
                <Button variant="ghost" onClick={openProviderSetup}>
                  {t("onboarding.provider.open_setup")}
                </Button>
                <Button
                  disabled={busy || selectedScope === "invalid"}
                  onClick={() => void testConnection()}>
                  {busy && <Loader2 className="icon-sm animate-spin" />}
                  {t(
                    connectionError
                      ? "onboarding.provider.recheck"
                      : "settings.providers.test"
                  )}
                </Button>
              </>
            )}
            {stage === "model-choice" && (
              <>
                <Button
                  variant="secondary"
                  disabled={busy || selectedScope === "invalid"}
                  onClick={() => void testConnection()}>
                  {t("onboarding.model.refresh")}
                </Button>
                <Button
                  disabled={
                    busy || !hasSelectedModel(models, providerId, modelId)
                  }
                  onClick={() => void chooseModel()}>
                  {t(modelActionKey(connectionVerified))}
                </Button>
              </>
            )}
            {stage === "test-chat" && (
              <>
                <Button disabled={busy} variant="ghost" onClick={closeAndSkip}>
                  {t("onboarding.test_chat.skip")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      await openTestChat()
                    } catch {
                      setLoadError(true)
                    } finally {
                      setBusy(false)
                    }
                  }}>
                  {t("onboarding.test_chat.open_chat")}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AddProviderDialog
        open={addProviderOpen}
        onOpenChange={setAddProviderOpen}
        onAdd={addProvider}
      />
    </>
  )
}

import type {
  ProvidersListModelsResult,
  PublicProviderConfig
} from "@ollama-client/contracts/provider-rpc"
