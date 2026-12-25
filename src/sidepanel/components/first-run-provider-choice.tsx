import type { PublicProviderConfig } from "@ollama-client/contracts/provider-rpc"
import { Globe, Plus, Server } from "lucide-react"
import { lazy, type ReactNode, Suspense, useId } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import {
  KEY_PRESETS,
  type KeyPreset
} from "@/features/model/components/add-provider-dialog"
import { OllamaInstallLink } from "@/features/model/components/ollama-install-link"
import {
  configuredEndpoint,
  providerEndpointScope as providerScope
} from "@/lib/providers/base-url"
import type { EndpointScope } from "@/lib/providers/endpoint-scope"
import { ProviderId } from "@/lib/providers/types"

const BrowserBuiltInCard = lazy(async () => ({
  default: (await import("@/features/model/components/browser-built-in-card"))
    .BrowserBuiltInCard
}))

const destinationLabel = {
  loopback: "onboarding.provider.local",
  "local-network": "onboarding.provider.local_network",
  remote: "onboarding.provider.remote",
  invalid: "settings.providers.add.url_invalid"
} satisfies Record<EndpointScope, string>

/** Where this provider's requests go, and whether a key is saved for it. */
export const ProviderDestination = ({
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

const choiceCls =
  "min-w-0 rounded-control border p-2.5 text-left text-sm hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-ring"

const Choice = ({
  icon: Icon,
  name,
  children,
  onClick
}: {
  icon: typeof Server
  name: string
  children?: ReactNode
  onClick: () => void
}) => (
  <button type="button" className={choiceCls} onClick={onClick}>
    <span className="flex items-center gap-2 font-medium">
      <Icon className="icon-sm shrink-0" />
      {name}
    </span>
    {children}
  </button>
)

const ChoiceSection = ({
  title,
  children
}: {
  title: string
  children: ReactNode
}) => {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId} className="grid gap-2">
      <h3 id={titleId} className="text-xs font-medium text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  )
}

/** The first question of setup: use a model on this computer, or one behind an API key. */
export const FirstRunProviderChoice = ({
  providers,
  onChoose,
  onUseKey,
  onAddOther
}: {
  providers: PublicProviderConfig[]
  onChoose: (provider: PublicProviderConfig) => void
  onUseKey: (preset: KeyPreset) => void
  onAddOther: () => void
}) => {
  const { t } = useTranslation()
  const local = providers.filter(
    (provider) => providerScope(provider) === "loopback"
  )
  const elsewhere = providers.filter(
    (provider) => providerScope(provider) !== "loopback"
  )
  const newKeyPresets = KEY_PRESETS.filter(
    ({ serviceProfile }) =>
      !providers.some((provider) => provider.serviceProfile === serviceProfile)
  )

  return (
    <div className="@container max-h-[60vh] space-y-4 overflow-y-auto pt-1">
      {/* Needs no server; it shows only where the browser has a model. */}
      <Suspense fallback={null}>
        <BrowserBuiltInCard />
      </Suspense>
      {local.length > 0 && (
        <ChoiceSection title={t("onboarding.provider.on_this_computer")}>
          <div className="grid gap-2 @2xs:grid-cols-2">
            {local.map((provider) => (
              <Choice
                key={provider.id}
                icon={Server}
                name={provider.name}
                onClick={() => onChoose(provider)}>
                {provider.id !== ProviderId.BROWSER && (
                  <span className="block break-all text-micro text-muted-foreground">
                    {new URL(configuredEndpoint(provider)!).host}
                  </span>
                )}
              </Choice>
            ))}
          </div>
          <OllamaInstallLink className="h-auto justify-self-start px-0 text-xs" />
        </ChoiceSection>
      )}
      <ChoiceSection title={t("onboarding.provider.elsewhere")}>
        <div className="grid gap-2 @2xs:grid-cols-2">
          {newKeyPresets.map(({ preset, label }) => (
            <Choice
              key={preset}
              icon={Globe}
              name={label}
              onClick={() => onUseKey(preset)}
            />
          ))}
          {elsewhere.map((provider) => (
            <Choice
              key={provider.id}
              icon={providerScope(provider) === "remote" ? Globe : Server}
              name={provider.name}
              onClick={() => onChoose(provider)}>
              <ProviderDestination provider={provider} />
            </Choice>
          ))}
        </div>
        <Button
          type="button"
          variant="link"
          className="h-auto justify-self-start px-0 text-xs"
          onClick={onAddOther}>
          <Plus className="icon-xs" />
          {t("settings.providers.add.title")}
        </Button>
      </ChoiceSection>
    </div>
  )
}
