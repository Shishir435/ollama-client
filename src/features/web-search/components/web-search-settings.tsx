import { CheckCircle, Info, Loader2, Search, TriangleAlert } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { SecretKeyField } from "@/components/forms"
import {
  SettingsFormField,
  SettingsSliderField,
  SettingsSwitch,
  StatusAlert
} from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { toast } from "@/hooks/use-toast"
import {
  getWebSearchBackend,
  listWebSearchBackends,
  type NativeWebSearchMode,
  type WebSearchAccess,
  type WebSearchExecutionSource,
  type WebSearchProviderConfig,
  type WebSearchProviderId,
  type WebSearchSafeSearch
} from "@/lib/tools/web-search"
import { testWebSearch } from "../lib/test-web-search"
import {
  useWebSearchConfig,
  withSearchProvider
} from "../stores/web-search-config-store"
import {
  queueWebSearchKeyRemoval,
  undoWebSearchKeyRemoval,
  usePendingWebSearchKeyRemoval
} from "../stores/web-search-key-removal"

const safeSearchValues: WebSearchSafeSearch[] = ["off", "moderate", "strict"]
const executionSources: WebSearchExecutionSource[] = [
  "native",
  "auto",
  "client"
]
const nativeModes: NativeWebSearchMode[] = ["cached", "indexed", "live"]

const providerGroups: { access: WebSearchAccess; label: string }[] = [
  { access: "keyless", label: "settings.web_search.access.keyless" },
  { access: "self-hosted", label: "settings.web_search.access.self_hosted" },
  { access: "api-key", label: "settings.web_search.access.api_key" }
]
const backends = listWebSearchBackends()

/** Everything a test exercises: the whole configuration except its on/off. */
const testedSettings = ({
  enabled: _enabled,
  ...rest
}: WebSearchProviderConfig): string => JSON.stringify(rest)

export const WebSearchSettings = () => {
  const { t } = useTranslation()
  const { config, updateConfig } = useWebSearchConfig()
  const [isTesting, setIsTesting] = useState(false)
  const [testState, setTestState] = useState<"success" | "error" | null>(null)
  const [testSuccess, setTestSuccess] = useState({
    count: 0,
    enabledByTest: false
  })
  const [testFailure, setTestFailure] = useState<{
    key: string
    params?: Record<string, string | number>
  }>({ key: "settings.web_search.test.error" })
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  /**
   * A change from anywhere — this form or another open settings page through
   * the storage watcher — ends a running test, whose result would describe
   * settings no longer stored. The latest `enabled` is read through a ref so
   * a late success never acts on the value captured when it started.
   */
  const settingsKey = testedSettings(config)
  const latestEnabled = useRef(config.enabled)
  useEffect(() => {
    latestEnabled.current = config.enabled
  }, [config.enabled])
  useEffect(() => {
    if (!abortRef.current) return
    abortRef.current.abort()
    abortRef.current = null
    setIsTesting(false)
    setTestState(null)
  }, [settingsKey])

  const backend = getWebSearchBackend(config.provider)
  const executionSource = config.executionSource ?? "client"
  const nativeMode = config.nativeMode ?? "cached"
  const visibleFields = backend?.fields ?? []
  const providerBaseUrl = visibleFields.includes("endpoint")
    ? undefined
    : backend?.baseUrl

  const removingKey = usePendingWebSearchKeyRemoval()
  /**
   * The key as it stood before the first keystroke of an edit, so Cancel can
   * put it back: typing saves through `updateConfig` as it goes, which would
   * otherwise leave the half-typed text as the stored key.
   */
  const [keyBeforeEdit, setKeyBeforeEdit] = useState<{
    provider: string
    apiKey: string
  } | null>(null)

  /**
   * Every edit goes through here, and every edit ends a test still running:
   * its result describes the settings it started with, and a late success
   * would otherwise turn search on for settings nobody tested.
   */
  const update = (updates: Partial<WebSearchProviderConfig>) => {
    abortRef.current?.abort()
    abortRef.current = null
    setIsTesting(false)
    setTestState(null)
    updateConfig(updates)
  }

  const cancelKeyRemoval = undoWebSearchKeyRemoval

  /**
   * Removing a key is queued for a few seconds with an Undo, so one stray
   * click cannot delete a credential the user would have to fetch again. The
   * wait and the write belong to the key-removal store, which outlives this
   * form. Queuing one ends any test result shown for the key.
   */
  const queueKeyRemoval = () => {
    setKeyBeforeEdit(null)
    setTestState(null)
    queueWebSearchKeyRemoval(config.provider, () =>
      toast({ title: t("settings.write_failed"), variant: "destructive" })
    )
  }

  const testSearch = async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller

    setIsTesting(true)
    setTestState(null)
    try {
      const result = await testWebSearch(config, signal)
      if (signal.aborted) return
      if (!result.ok) {
        setTestFailure({ key: result.key, params: result.params })
        setTestState("error")
        return
      }
      setTestState("success")
      /**
       * Web search starts off because nothing says its backend is there. A test
       * that returned results is the proof, so it turns itself on — through
       * `updateConfig` directly, since `update` would clear the result being
       * shown.
       */
      const enabledByTest = !latestEnabled.current
      if (enabledByTest) updateConfig({ enabled: true })
      setTestSuccess({ count: result.count, enabledByTest })
    } catch {
      /** Only an aborted test throws, and its result is no longer wanted. */
    } finally {
      if (!signal.aborted) setIsTesting(false)
    }
  }

  const sourceControls = (
    <div className="grid gap-4 md:grid-cols-2">
      <SettingsFormField
        htmlFor="web-search-execution-source"
        label={t("settings.web_search.execution_source.label")}
        description={t("settings.web_search.execution_source.description")}
        className="min-w-0"
        focusId="web-search-execution-source">
        <Select
          value={executionSource}
          onValueChange={(executionSource) =>
            update({
              executionSource: executionSource as WebSearchExecutionSource
            })
          }>
          <SelectTrigger id="web-search-execution-source" className="w-full">
            <SelectValue>
              {() =>
                t(`settings.web_search.execution_source.${executionSource}`)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {executionSources.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(`settings.web_search.execution_source.${value}`)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingsFormField>

      {executionSource !== "client" && (
        <SettingsFormField
          htmlFor="web-search-native-mode"
          label={t("settings.web_search.native_mode.label")}
          description={t("settings.web_search.native_mode.description")}
          className="min-w-0"
          focusId="web-search-native-mode">
          <Select
            value={nativeMode}
            onValueChange={(nativeMode) =>
              update({ nativeMode: nativeMode as NativeWebSearchMode })
            }>
            <SelectTrigger id="web-search-native-mode" className="w-full">
              <SelectValue>
                {() => t(`settings.web_search.native_mode.${nativeMode}`)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {nativeModes.map((value) => (
                  <SelectItem key={value} value={value}>
                    <span className="flex flex-col items-start gap-0.5">
                      <span>
                        {t(`settings.web_search.native_mode.${value}`)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {t(`settings.web_search.native_mode.${value}_hint`)}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsFormField>
      )}
    </div>
  )

  return (
    <div className="space-y-4">
      <SettingsSwitch
        id="web-search-enabled"
        label={t("settings.web_search.enable.label")}

        checked={!!config.enabled}
        onCheckedChange={(enabled) => update({ enabled })}
      />

      {executionSource === "client" ? (
        <SettingsLevelGate>{sourceControls}</SettingsLevelGate>
      ) : (
        sourceControls
      )}

      <StatusAlert
        variant="info"
        icon={Info}
        title={t("settings.web_search.privacy.title")}
        description={t(`settings.web_search.privacy.${executionSource}`)}
      />

      {executionSource !== "native" && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <SettingsFormField
              htmlFor="web-search-provider"
              label={t("settings.web_search.provider.label")}
              description={t(
                backend?.noteKey ?? "settings.web_search.provider.description"
              )}
              className="min-w-0"
              focusId="web-search-provider">
              <Select
                value={config.provider}
                onValueChange={(provider) => {
                  cancelKeyRemoval()
                  setKeyBeforeEdit(null)
                  update(
                    withSearchProvider(config, provider as WebSearchProviderId)
                  )
                }}>
                <SelectTrigger id="web-search-provider" className="w-full">
                  <SelectValue>
                    {() => (backend ? t(backend.labelKey) : config.provider)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {providerGroups.map(({ access, label }) => (
                    <SelectGroup key={access}>
                      <SelectLabel>{t(label)}</SelectLabel>
                      {backends
                        .filter((item) => item.access === access)
                        .map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {t(item.labelKey)}
                          </SelectItem>
                        ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </SettingsFormField>

            {backend?.supports.safeSearch && (
              <SettingsLevelGate settingId="web-search-safe-search">
                <SettingsFormField
                  htmlFor="web-search-safe-search"
                  label={t("settings.web_search.safe_search.label")}
                  description={t("settings.web_search.safe_search.description")}
                  className="min-w-0"
                  focusId="web-search-safe-search">
                  <Select
                    value={config.safeSearch}
                    onValueChange={(safeSearch) =>
                      update({ safeSearch: safeSearch as WebSearchSafeSearch })
                    }>
                    <SelectTrigger
                      id="web-search-safe-search"
                      className="w-full">
                      <SelectValue>
                        {() =>
                          t(
                            `settings.web_search.safe_search.${config.safeSearch ?? "moderate"}`
                          )
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {safeSearchValues.map((value) => (
                          <SelectItem key={value} value={value}>
                            {t(`settings.web_search.safe_search.${value}`)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </SettingsFormField>
              </SettingsLevelGate>
            )}
          </div>

          {visibleFields.includes("endpoint") && (
            <SettingsFormField
              htmlFor="web-search-endpoint"
              label={t("settings.web_search.endpoint.label")}
              description={t("settings.web_search.endpoint.description")}
              focusId="web-search-endpoint">
              <Input
                id="web-search-endpoint"
                type="url"
                value={config.endpoint ?? ""}
                placeholder="http://localhost:8080"
                onChange={(event) => update({ endpoint: event.target.value })}
              />
            </SettingsFormField>
          )}

          {providerBaseUrl && (
            <SettingsFormField
              label={t("settings.web_search.base_url.label")}
              description={t("settings.web_search.base_url.description")}>
              <div className="rounded-control border border-border bg-surface-sunken px-3 py-2 font-mono text-xs text-muted-foreground">
                {providerBaseUrl}
              </div>
            </SettingsFormField>
          )}

          {visibleFields.includes("apiKey") && (
            <SettingsFormField
              htmlFor="web-search-api-key"
              label={t("settings.web_search.api_key.label")}
              description={
                <>
                  {t(
                    backend?.apiKeyDescriptionKey ??
                      "settings.web_search.api_key.description"
                  )}
                  {backend?.apiKeyUrl && (
                    <>
                      {" "}
                      <a
                        href={backend.apiKeyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-foreground underline underline-offset-2">
                        {t(
                          backend.freeKey
                            ? "settings.web_search.get_free_key"
                            : "settings.web_search.get_key"
                        )}
                      </a>
                    </>
                  )}
                </>
              }
              focusId="web-search-api-key">
              <SecretKeyField
                key={config.provider}
                id="web-search-api-key"
                stored={Boolean(
                  keyBeforeEdit?.provider === config.provider
                    ? keyBeforeEdit.apiKey
                    : config.apiKey
                )}
                value={config.apiKey ?? ""}
                onChange={(apiKey) => {
                  if (keyBeforeEdit?.provider !== config.provider) {
                    setKeyBeforeEdit({
                      provider: config.provider,
                      apiKey: config.apiKey ?? ""
                    })
                  }
                  update({ apiKey })
                }}
                onRemove={queueKeyRemoval}
                removePending={removingKey === config.provider}
                removePendingLabel={t(
                  "settings.web_search.api_key.remove_pending"
                )}
                onUndoRemove={cancelKeyRemoval}
                onCancelReplace={() => {
                  const before = keyBeforeEdit
                  setKeyBeforeEdit(null)
                  if (before?.provider === config.provider) {
                    update({ apiKey: before.apiKey })
                  }
                }}
              />
            </SettingsFormField>
          )}

          {config.provider === "searxng" && (
            <SettingsLevelGate>
              <SettingsSliderField
                label={t("settings.web_search.searxng_pages.label")}
                description={t("settings.web_search.searxng_pages.description")}
                value={config.searxngPages ?? 1}
                min={1}
                max={3}
                step={1}
                onValueChange={(searxngPages) => update({ searxngPages })}
                valueLabel={t("settings.web_search.searxng_pages.value", {
                  count: config.searxngPages ?? 1
                })}
              />
            </SettingsLevelGate>
          )}

          <SettingsSwitch
            id="web-search-read-pages"
            label={t("settings.web_search.read_pages.label")}
            description={t("settings.web_search.read_pages.description")}
            checked={config.readPages !== false}
            onCheckedChange={(readPages) => updateConfig({ readPages })}
          />

          <SettingsLevelGate settingId="web-search-result-count">
            <SettingsSliderField
              focusId="web-search-result-count"
              label={t("settings.web_search.result_count.label")}
              description={t("settings.web_search.result_count.description")}
              value={config.count ?? 5}
              min={1}
              max={10}
              step={1}
              onValueChange={(count) => update({ count })}
              valueLabel={t("settings.web_search.result_count.value", {
                count: config.count ?? 5
              })}
            />
          </SettingsLevelGate>

          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={testSearch}
              disabled={isTesting || !backend}>
              {isTesting ? (
                <Loader2 className="icon-md animate-spin" />
              ) : (
                <Search className="icon-md" />
              )}
              {t("settings.web_search.test.button")}
            </Button>
          </div>

          {testState === "success" && (
            <StatusAlert
              variant="success"
              icon={CheckCircle}
              title={t("settings.web_search.test.success_title")}
              description={[
                t("settings.web_search.test.success", {
                  count: testSuccess.count
                }),
                testSuccess.enabledByTest
                  ? t("settings.web_search.test.enabled_after_success")
                  : ""
              ]
                .filter(Boolean)
                .join(" ")}
            />
          )}
          {testState === "error" && (
            <StatusAlert
              variant="destructive"
              icon={TriangleAlert}
              title={t("settings.web_search.test.error_title")}
              description={t(testFailure.key, testFailure.params)}
            />
          )}
        </>
      )}
    </div>
  )
}
