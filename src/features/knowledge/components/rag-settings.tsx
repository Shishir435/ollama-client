import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  ConfirmActionDialog,
  SettingsActionRow,
  SettingsFormField,
  SettingsSliderField,
  SettingsSwitch
} from "@/components/settings"
import { SettingsLevelGate } from "@/components/settings/settings-disclosure"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from "@/components/ui/accordion"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useConfirmAction } from "@/hooks/use-confirm-action"
import { useSetting } from "@/hooks/use-setting"
import { useSynchronizedDraft } from "@/hooks/use-synchronized-draft"
import { browser } from "@/lib/browser-api"
import { knowledgeConfig } from "@/lib/config/knowledge-config"
import { DEFAULT_EMBEDDING_CONFIG } from "@/lib/constants"
import {
  createKnowledgeSet,
  DEFAULT_KNOWLEDGE_SET_ID,
  DEFAULT_RAG_PROMPT,
  deleteKnowledgeSet,
  KnowledgeSetBusyError,
  getActiveKnowledgeSetId,
  listKnowledgeSets,
  setActiveKnowledgeSetId,
  updateKnowledgeSet
} from "@/lib/knowledge/knowledge-sets"
import { SETTINGS } from "@/lib/storage/settings"
import { readCatalog, WORKSPACE_KEY } from "@/lib/workspaces/catalog"

export const RAGSettings = () => {
  const { t } = useTranslation()

  const [config, setConfig] = useSetting(SETTINGS.EMBEDDING_CONFIG)

  const defaultTopK =
    config.defaultSearchLimit ?? DEFAULT_EMBEDDING_CONFIG.defaultSearchLimit
  const [topK, setTopK] = useSynchronizedDraft(
    JSON.stringify(defaultTopK),
    defaultTopK
  )
  const [knowledgeSets, setKnowledgeSets] = useState<
    Array<{
      id: string
      name: string
      ragPrompt?: string
      questionPrompt?: string
      retrieval?: {
        topK?: number
        minSimilarity?: number
        minRerankScore?: number
      }
    }>
  >([])
  const [activeKnowledgeSetId, setActiveKnowledgeSetIdState] = useState("")
  const [newSetName, setNewSetName] = useState("")
  const [defaultQuestionPrompt, setDefaultQuestionPrompt] = useState("")
  const defaultMinRerankScore =
    config.minRerankScore ?? DEFAULT_EMBEDDING_CONFIG.minRerankScore
  const [minRerankScore, setMinRerankScore] = useSynchronizedDraft(
    JSON.stringify(defaultMinRerankScore),
    defaultMinRerankScore
  )
  const deleteSetDialog = useConfirmAction()
  const [deleteError, setDeleteError] = useState<{ id: string; key: string }>()
  const [owners, setOwners] = useState<string[]>([])
  useEffect(() => {
    let disposed = false
    const refresh = () =>
      void readCatalog()
        .then((data) => {
          if (!disposed)
            setOwners(
              data.items
                .filter((w) => w.knowledgeSetId === activeKnowledgeSetId)
                .map((w) => w.name)
            )
        })
        .catch(() => {
          if (!disposed) setOwners([])
        })
    const changed = (changes: Record<string, unknown>) => {
      if (Object.hasOwn(changes, WORKSPACE_KEY)) refresh()
    }
    refresh()
    browser.storage.onChanged.addListener(changed)
    return () => {
      disposed = true
      browser.storage.onChanged.removeListener(changed)
    }
  }, [activeKnowledgeSetId])

  const activeSet = knowledgeSets.find((set) => set.id === activeKnowledgeSetId)
  const activeDraftSource = JSON.stringify([
    activeSet?.id,
    activeSet?.name,
    activeSet?.ragPrompt,
    activeSet?.questionPrompt,
    activeSet?.retrieval?.topK,
    activeSet?.retrieval?.minSimilarity,
    topK,
    defaultQuestionPrompt
  ])
  const [knowledgeDraft, setKnowledgeDraft] = useSynchronizedDraft(
    activeDraftSource,
    {
      prompt: activeSet?.ragPrompt || DEFAULT_RAG_PROMPT,
      questionPrompt: activeSet?.questionPrompt || defaultQuestionPrompt,
      topK: activeSet?.retrieval?.topK ?? topK,
      minSimilarity:
        activeSet?.retrieval?.minSimilarity ??
        DEFAULT_EMBEDDING_CONFIG.defaultMinSimilarity,
      name: activeSet?.name ?? ""
    }
  )
  const { prompt: knowledgePrompt, questionPrompt: knowledgeQuestionPrompt } =
    knowledgeDraft
  const knowledgeTopK = knowledgeDraft.topK
  const knowledgeMinSimilarity = knowledgeDraft.minSimilarity
  const knowledgeSetName = knowledgeDraft.name
  const setKnowledgePrompt = (prompt: string) =>
    setKnowledgeDraft((current) => ({ ...current, prompt }))
  const setKnowledgeQuestionPrompt = (questionPrompt: string) =>
    setKnowledgeDraft((current) => ({ ...current, questionPrompt }))
  const setKnowledgeTopK = (nextTopK: number) =>
    setKnowledgeDraft((current) => ({ ...current, topK: nextTopK }))
  const setKnowledgeMinSimilarity = (minSimilarity: number) =>
    setKnowledgeDraft((current) => ({ ...current, minSimilarity }))
  const setKnowledgeSetName = (name: string) =>
    setKnowledgeDraft((current) => ({ ...current, name }))

  // Load initial values
  useEffect(() => {
    const loadSettings = async () => {
      const questionPrompt = await knowledgeConfig.getQuestionPrompt()
      setDefaultQuestionPrompt(questionPrompt)
      const sets = await listKnowledgeSets()
      const activeId = await getActiveKnowledgeSetId()
      setKnowledgeSets(sets)
      setActiveKnowledgeSetIdState(activeId)
    }
    void loadSettings()
  }, [])

  const refreshKnowledgeSets = async () => {
    const sets = await listKnowledgeSets()
    setKnowledgeSets(sets)
  }

  const handleCreateKnowledgeSet = async () => {
    const name = newSetName.trim()
    if (!name) return
    const created = await createKnowledgeSet({ name })
    await setActiveKnowledgeSetId(created.id)
    setActiveKnowledgeSetIdState(created.id)
    setNewSetName("")
    await refreshKnowledgeSets()
  }

  const handleKnowledgeSetChange = async (value: string) => {
    await setActiveKnowledgeSetId(value)
    setActiveKnowledgeSetIdState(value)
  }

  const updateKnowledgeRetrieval = async (updates: {
    topK?: number
    minSimilarity?: number
    minRerankScore?: number
  }) => {
    if (!activeSet) return
    await updateKnowledgeSet(activeSet.id, {
      retrieval: {
        ...activeSet.retrieval,
        ...updates
      }
    })
    await refreshKnowledgeSets()
  }

  const handleTopKChange = (value: number[]) => {
    const k = value[0]
    setTopK(k)
    setConfig((prev) => ({
      ...(prev ?? DEFAULT_EMBEDDING_CONFIG),
      defaultSearchLimit: k
    }))
    knowledgeConfig.setRetrievalTopK(k)
  }

  const handleKnowledgePromptChange = async (
    e: React.ChangeEvent<HTMLTextAreaElement>
  ) => {
    const value = e.target.value
    setKnowledgePrompt(value)
    if (!activeSet) return
    await updateKnowledgeSet(activeSet.id, { ragPrompt: value })
    await refreshKnowledgeSets()
  }

  const handleKnowledgeQuestionPromptChange = async (
    e: React.ChangeEvent<HTMLTextAreaElement>
  ) => {
    const value = e.target.value
    setKnowledgeQuestionPrompt(value)
    if (!activeSet) return
    await updateKnowledgeSet(activeSet.id, { questionPrompt: value })
    await refreshKnowledgeSets()
  }

  const handleRenameKnowledgeSet = async () => {
    if (!activeSet) return
    const name = knowledgeSetName.trim()
    if (!name) return
    await updateKnowledgeSet(activeSet.id, { name })
    await refreshKnowledgeSets()
  }

  const handleDeleteKnowledgeSet = async () => {
    if (!activeSet || activeSet.id === DEFAULT_KNOWLEDGE_SET_ID) return
    if (
      (await readCatalog()).items.some((w) => w.knowledgeSetId === activeSet.id)
    )
      return
    setDeleteError(undefined)
    try {
      await deleteKnowledgeSet(activeSet.id)
    } catch (error) {
      setDeleteError({
        id: activeSet.id,
        key:
          error instanceof KnowledgeSetBusyError
            ? "knowledge_sets.delete_busy"
            : "knowledge_sets.delete_failed"
      })
      return
    }
    const activeId = await getActiveKnowledgeSetId()
    setActiveKnowledgeSetIdState(activeId)
    await refreshKnowledgeSets()
  }

  const handleRAGToggle = async (checked: boolean) => {
    setUseRAG(checked)
  }

  const [useRAG, setUseRAG] = useSetting(SETTINGS.USE_RAG)

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <SettingsSwitch
          id="rag-enabled"
          label={t("model.embedding_config.rag_enable_label")}
          description={t("model.embedding_config.rag_enable_description")}
          checked={useRAG}
          onCheckedChange={handleRAGToggle}
        />

        <SettingsLevelGate settingId="use-reranking">
          <SettingsSwitch
            id="use-reranking"
            label={t("model.embedding_config.reranking_label")}
            description={t("model.embedding_config.reranking_description")}
            checked={config.useReranking ?? false}
            onCheckedChange={(checked) =>
              setConfig((prev) => ({
                ...(prev ?? DEFAULT_EMBEDDING_CONFIG),
                useReranking: checked,
                rerankerBackend: checked ? "cosine" : "none"
              }))
            }
          />
        </SettingsLevelGate>
      </div>

      <SettingsLevelGate settingId="search-limit-topk">
        <SettingsSliderField
          focusId="search-limit-topk"
          label={t("model.embedding_config.search_limit_label")}
          valueLabel={t("model.embedding_config.search_limit_value", {
            limit: topK
          })}
          description={t("model.embedding_config.search_limit_description")}
          value={topK}
          min={1}
          max={20}
          step={1}
          onValueChange={(value) => handleTopKChange([value])}
        />
      </SettingsLevelGate>

      <SettingsLevelGate settingId="min-rerank-score">
        <SettingsSliderField
          focusId="min-rerank-score"
          label={t("knowledge_sets.min_rerank_label")}
          valueLabel={minRerankScore.toFixed(2)}
          description={t("knowledge_sets.min_rerank_description")}
          value={minRerankScore}
          min={0}
          max={1}
          step={0.05}
          onValueChange={(next) => {
            setMinRerankScore(next)
            setConfig((prev) => ({
              ...(prev ?? DEFAULT_EMBEDDING_CONFIG),
              minRerankScore: next
            }))
          }}
        />
      </SettingsLevelGate>

      <SettingsLevelGate settingId="active-knowledge-set">
        <SettingsFormField
          focusId="active-knowledge-set"
          htmlFor="active-knowledge-set-select"
          label={t("knowledge_sets.active_label")}
          description={t("knowledge_sets.active_description")}>
          <Select
            value={activeKnowledgeSetId}
            onValueChange={(value) => {
              if (value !== null) void handleKnowledgeSetChange(value)
            }}>
            <SelectTrigger id="active-knowledge-set-select">
              <SelectValue
                placeholder={t("knowledge_sets.active_placeholder")}
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {knowledgeSets.map((set) => (
                  <SelectItem key={set.id} value={set.id}>
                    {set.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsFormField>

        <Accordion className="w-full">
          <AccordionItem value="knowledge-sets">
            <AccordionTrigger>{t("knowledge_sets.title")}</AccordionTrigger>
            <AccordionContent className="space-y-6 pt-4">
              <SettingsFormField
                label={t("knowledge_sets.create_label")}
                description={t("knowledge_sets.create_description")}>
                <SettingsActionRow>
                  <Input
                    value={newSetName}
                    placeholder={t("knowledge_sets.create_placeholder")}
                    onChange={(e) => setNewSetName(e.target.value)}
                  />
                  <Button type="button" onClick={handleCreateKnowledgeSet}>
                    {t("knowledge_sets.create_button")}
                  </Button>
                </SettingsActionRow>
              </SettingsFormField>

              {activeSet && (
                <>
                  <SettingsFormField
                    label={t("knowledge_sets.rename_label")}
                    description={t("knowledge_sets.rename_description")}>
                    <SettingsActionRow>
                      <Input
                        value={knowledgeSetName}
                        placeholder={t("knowledge_sets.rename_placeholder")}
                        onChange={(e) => setKnowledgeSetName(e.target.value)}
                        disabled={activeSet.id === DEFAULT_KNOWLEDGE_SET_ID}
                      />
                      <Button
                        type="button"
                        onClick={handleRenameKnowledgeSet}
                        disabled={
                          activeSet.id === DEFAULT_KNOWLEDGE_SET_ID ||
                          !knowledgeSetName.trim()
                        }>
                        {t("knowledge_sets.rename_button")}
                      </Button>
                    </SettingsActionRow>
                  </SettingsFormField>

                  <SettingsFormField
                    label={t("knowledge_sets.delete_label")}
                    description={
                      deleteError?.id === activeSet.id
                        ? t(deleteError.key)
                        : owners.length
                          ? t("workspaces.inUse", { names: owners.join(", ") })
                          : t("knowledge_sets.delete_description")
                    }>
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={deleteSetDialog.openDialog}
                      disabled={
                        owners.length > 0 ||
                        activeSet.id === DEFAULT_KNOWLEDGE_SET_ID
                      }>
                      {t("knowledge_sets.delete_button")}
                    </Button>
                  </SettingsFormField>

                  <SettingsFormField
                    label={t("knowledge_sets.prompt_label")}
                    description={t("knowledge_sets.prompt_description")}>
                    <Textarea
                      value={knowledgePrompt}
                      onChange={handleKnowledgePromptChange}
                      className="min-h-40"
                    />
                  </SettingsFormField>

                  <SettingsFormField
                    label={t("knowledge_sets.question_prompt_label")}
                    description={t(
                      "knowledge_sets.question_prompt_description"
                    )}>
                    <Textarea
                      value={knowledgeQuestionPrompt}
                      onChange={handleKnowledgeQuestionPromptChange}
                      className="min-h-40"
                    />
                  </SettingsFormField>

                  <SettingsSliderField
                    label={t("knowledge_sets.topk_label")}
                    valueLabel={knowledgeTopK}
                    description={t("knowledge_sets.topk_description")}
                    value={knowledgeTopK}
                    min={1}
                    max={20}
                    step={1}
                    onValueChange={(next) => {
                      setKnowledgeTopK(next)
                      updateKnowledgeRetrieval({ topK: next })
                    }}
                  />

                  <SettingsSliderField
                    label={t("knowledge_sets.min_similarity_label")}
                    valueLabel={knowledgeMinSimilarity.toFixed(2)}
                    description={t("knowledge_sets.min_similarity_description")}
                    value={knowledgeMinSimilarity}
                    min={0}
                    max={1}
                    step={0.05}
                    onValueChange={(next) => {
                      setKnowledgeMinSimilarity(next)
                      updateKnowledgeRetrieval({ minSimilarity: next })
                    }}
                  />
                </>
              )}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </SettingsLevelGate>
      <ConfirmActionDialog
        {...deleteSetDialog}
        title={t("knowledge_sets.delete_confirm", {
          name: activeSet?.name ?? ""
        })}
        destructive
        onConfirm={handleDeleteKnowledgeSet}
      />
    </div>
  )
}
