import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { loadConnectors } from "@/features/connectors/hooks/connector-commands"
import { isOfferableConnector } from "@/features/connectors/hooks/use-chat-connector-selection"
import { useProviderModels } from "@/features/model/hooks/use-provider-models"
import { isEmbeddingModel } from "@/features/model/lib/model-utils"
import { DEFAULT_PROVIDER_ID } from "@/lib/constants"
import { listKnowledgeSets } from "@/lib/knowledge/knowledge-sets"
import { isChatModel } from "@/lib/onboarding/chat-models"
import { TOOL_FAMILIES } from "@/lib/tools/tool-families"
import type { Workspace } from "@/lib/workspaces/catalog"
import { isLocalModel } from "@/lib/workspaces/policy"
export const selectClass =
  "min-w-0 w-full rounded-control border border-stroke-control bg-surface-sunken px-2 py-1.5 text-sm text-foreground"
export function WorkspaceEditor({
  initial,
  save,
  busy,
  remove
}: {
  initial?: Workspace
  save: (next: Workspace) => void
  busy: boolean
  remove: () => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<Workspace>(
    () =>
      initial ?? {
        id: crypto.randomUUID(),
        name: "",
        instructions: "",
        knowledgeSetId: "",
        pages: [],
        localOnly: false,
        disabledTools: ["web"],
        disabledConnectors: []
      }
  )
  const [sets, setSets] = useState<
    Awaited<ReturnType<typeof listKnowledgeSets>>
  >([])
  const [connectors, setConnectors] = useState<
    Awaited<ReturnType<typeof loadConnectors>>
  >([])
  const { models, enabledProviders, providersKnown, isLoading } =
    useProviderModels()
  useEffect(() => {
    void listKnowledgeSets()
      .then((list) => {
        setSets(list)
        /** A deleted set would otherwise be saved as a dangling id. */
        setDraft((prev) =>
          prev.knowledgeSetId && !list.some((s) => s.id === prev.knowledgeSetId)
            ? { ...prev, knowledgeSetId: "" }
            : prev
        )
      })
      .catch(() => setSets([]))
    void loadConnectors()
      .then((items) => setConnectors(items.filter(isOfferableConnector)))
      .catch(() => setConnectors([]))
  }, [])
  const patch = (value: Partial<Workspace>) =>
    setDraft((prev) => ({ ...prev, ...value }))
  const isLocal = (model: NonNullable<Workspace["model"]>) => {
    const provider = enabledProviders.find((p) => p.id === model.providerId)
    return !!provider && isLocalModel(provider, model.modelId)
  }
  const choices = models
    .filter(
      (m) =>
        isChatModel(m) && !isEmbeddingModel(m.name, m.details?.families ?? [])
    )
    .map((m) => ({
      modelId: m.name,
      providerId: m.providerId || DEFAULT_PROVIDER_ID
    }))
    .filter((m) => !draft.localOnly || isLocal(m))
  const key = (model: Workspace["model"]) =>
    model ? JSON.stringify([model.providerId, model.modelId]) : ""
  const extra =
    draft.model && !choices.some((m) => key(m) === key(draft.model))
      ? draft.model
      : undefined
  return (
    <form
      className="flex flex-col gap-4 p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        if (draft.name.trim()) save({ ...draft, name: draft.name.trim() })
      }}>
      <label className="flex flex-col gap-1.5">
        {t("workspaces.name")}
        <Input
          required
          maxLength={60}
          value={draft.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        {t("workspaces.model")}
        <select
          className={selectClass}
          value={key(draft.model)}
          onChange={(e) =>
            patch({
              model: [...choices, ...(extra ? [extra] : [])].find(
                (m) => key(m) === e.target.value
              )
            })
          }>
          <option value="">{t("workspaces.inherit")}</option>
          {extra && (
            <option value={key(extra)}>
              {isLoading
                ? extra.modelId
                : t("workspaces.unavailable", { model: extra.modelId })}
            </option>
          )}
          {choices.map((m) => (
            <option key={key(m)} value={key(m)}>
              {m.modelId} · {m.providerId}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5">
        {t("workspaces.instructions")}
        <Textarea
          maxLength={8000}
          className="min-h-20 max-h-48"
          value={draft.instructions}
          onChange={(e) => patch({ instructions: e.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        {t("workspaces.set")}
        <select
          className={selectClass}
          value={
            sets.some((s) => s.id === draft.knowledgeSetId)
              ? draft.knowledgeSetId
              : ""
          }
          onChange={(e) => patch({ knowledgeSetId: e.target.value })}>
          <option value="">{t("workspaces.newSet")}</option>
          {sets.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <div className="space-y-2 border-t pt-3">
        <label className="flex items-center justify-between gap-2 font-medium">
          {t("workspaces.local")}
          <Switch
            checked={draft.localOnly}
            onCheckedChange={(localOnly) =>
              patch({
                localOnly,
                ...(localOnly &&
                  providersKnown &&
                  draft.model &&
                  !isLocal(draft.model) && { model: undefined })
              })
            }
          />
        </label>
        <p className="text-xs text-muted-foreground">
          {t("workspaces.privacy")}
        </p>
      </div>
      {!draft.localOnly && (
        <div className="divide-y border-t">
          {TOOL_FAMILIES.map((family) => (
            <label
              key={family}
              className="flex items-center justify-between gap-2 py-2">
              {t("settings.permissions.tools.families." + family + ".label")}
              <Switch
                checked={!draft.disabledTools.includes(family)}
                onCheckedChange={(on) =>
                  patch({
                    disabledTools: on
                      ? draft.disabledTools.filter((f) => f !== family)
                      : [...draft.disabledTools, family]
                  })
                }
              />
            </label>
          ))}
          {!draft.disabledTools.includes("connectors") &&
            connectors.map((c) => (
              <label
                className="flex items-center justify-between gap-2 py-2 pl-4"
                key={c.id}>
                {c.name}
                <Switch
                  checked={!draft.disabledConnectors.includes(c.id)}
                  onCheckedChange={(on) =>
                    patch({
                      disabledConnectors: on
                        ? draft.disabledConnectors.filter((id) => id !== c.id)
                        : [...draft.disabledConnectors, c.id]
                    })
                  }
                />
              </label>
            ))}
        </div>
      )}
      <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t bg-background py-3">
        {initial && (
          <Button
            type="button"
            variant="ghost"
            className="text-status-danger-text"
            disabled={busy}
            onClick={remove}>
            {t("workspaces.delete")}
          </Button>
        )}
        <Button
          className="ml-auto"
          type="submit"
          disabled={busy || !draft.name.trim()}>
          {t("common.save")}
        </Button>
      </div>
    </form>
  )
}
