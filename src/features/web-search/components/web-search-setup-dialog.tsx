import { Loader2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { SecretKeyField } from "@/components/forms"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { useChatContextSwitch } from "@/features/chat/hooks/use-chat-context-switch"
import { useSetting } from "@/hooks/use-setting"
import { useToast } from "@/hooks/use-toast"
import { SETTINGS } from "@/lib/storage/settings"
import {
  getWebSearchBackend,
  type WebSearchProviderId
} from "@/lib/tools/web-search"
import { type WebSearchTestResult, testWebSearch } from "../lib/test-web-search"
import {
  useWebSearchConfig,
  withSearchProvider
} from "../stores/web-search-config-store"

/** Two are enough to choose from here; settings has them all. */
const OFFERED: WebSearchProviderId[] = ["tavily", "ollama"]

/**
 * Sets up web search without leaving the chat. The key is saved only once a
 * real search with it worked, so a mistyped one never replaces what was there.
 */
const WebSearchSetupDialog = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { config, updateConfig } = useWebSearchConfig()
  const [active, setActive] = useChatContextSwitch("web")
  const [, setHint] = useSetting(SETTINGS.WEB_SEARCH_PROVIDER_HINT)
  const [provider, setProvider] = useState<WebSearchProviderId>(
    OFFERED.find((id) => id !== config.provider || !config.apiKey) ?? OFFERED[0]
  )
  const [key, setKey] = useState("")
  const [failure, setFailure] =
    useState<Extract<WebSearchTestResult, { ok: false }>>()
  const [checking, setChecking] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const backend = getWebSearchBackend(provider)
  const chosen = withSearchProvider(config, provider)
  const apiKey = key.trim() || (chosen.apiKey ?? "")

  /** A result of the last check says nothing about what is entered now. */
  const edit = (change: () => void) => {
    abortRef.current?.abort()
    setChecking(false)
    setFailure(undefined)
    change()
  }

  const check = async () => {
    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller
    setChecking(true)
    setFailure(undefined)
    const next = { ...chosen, apiKey }
    const result = await testWebSearch(next, signal).catch(() => undefined)
    if (signal.aborted) return
    setChecking(false)
    if (!result?.ok) {
      setFailure(result ?? { ok: false, key: "settings.web_search.test.error" })
      return
    }
    updateConfig({
      provider,
      apiKey,
      apiKeysByProvider: chosen.apiKeysByProvider,
      /** With only the model's own search allowed, this one would never run. */
      ...(config.executionSource === "native" && { executionSource: "client" }),
      enabled: true
    })
    if (!active) void setActive(true)
    void setHint(null)
    toast({ title: t("chat.web_search_setup.done") })
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            /** A form inside a portal still submits the one around it in React. */
            event.stopPropagation()
            void check()
          }}>
          <DialogHeader>
            <DialogTitle>{t("chat.web_search_setup.title")}</DialogTitle>
            <DialogDescription>
              {t("chat.web_search_setup.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="web-search-setup-provider">
              {t("chat.web_search_setup.provider")}
            </Label>
            <Select
              value={provider}
              onValueChange={(next) =>
                edit(() => {
                  setProvider(next as WebSearchProviderId)
                  setKey("")
                })
              }>
              <SelectTrigger id="web-search-setup-provider" className="w-full">
                <SelectValue>
                  {() => t(`settings.web_search.providers.${provider}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {OFFERED.map((id) => (
                  <SelectItem key={id} value={id}>
                    {t(`settings.web_search.providers.${id}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="web-search-setup-key">
              {t("settings.web_search.api_key.label")}
            </Label>
            <SecretKeyField
              key={provider}
              id="web-search-setup-key"
              stored={false}
              value={key}
              onChange={(value) => edit(() => setKey(value))}
              onRemove={() => setKey("")}
            />
            <p className="text-xs text-muted-foreground">
              {chosen.apiKey
                ? t("chat.web_search_setup.saved_key")
                : backend?.apiKeyDescriptionKey &&
                  t(backend.apiKeyDescriptionKey)}{" "}
              <a
                href={backend?.apiKeyUrl}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline underline-offset-2">
                {t(
                  backend?.freeKey
                    ? "settings.web_search.get_free_key"
                    : "settings.web_search.get_key"
                )}
              </a>
            </p>
          </div>
          {failure && (
            <p
              role="alert"
              className="rounded-control bg-tint-danger p-2 text-xs text-destructive">
              {t(failure.key, failure.params)}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={checking || !apiKey}>
              {checking && (
                <Loader2 aria-hidden className="icon-sm animate-spin" />
              )}
              {t("chat.web_search_setup.check")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default WebSearchSetupDialog
