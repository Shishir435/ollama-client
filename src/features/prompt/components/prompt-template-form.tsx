import { Plus } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { PromptTemplate } from "@/types"

interface Draft {
  title: string
  description: string
  category: string
  userPrompt: string
  systemPrompt: string
  tags: string
}

export interface PromptTemplateFormProps {
  /** The stored template while one is being edited. */
  initialValues?: PromptTemplate
  onCreate?: (
    template: Omit<PromptTemplate, "createdAt" | "usageCount">
  ) => void
  /** Only the fields that changed. */
  onEdit?: (changes: Partial<PromptTemplate>) => void
}

/** Long text is also saved while typing, in case the page closes mid-edit. */
const SAVE_PAUSE_MS = 600

const draftOf = (template?: PromptTemplate): Draft => ({
  title: template?.title ?? "",
  description: template?.description ?? "",
  category: template?.category ?? "",
  userPrompt: template?.userPrompt ?? "",
  systemPrompt: template?.systemPrompt ?? "",
  tags: template?.tags?.join(", ") ?? ""
})

const tagsOf = (value: string): string[] =>
  value
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean)

const REQUIRED: readonly string[] = ["title", "userPrompt"]

const isMissing = (field: string, value: string | undefined): boolean =>
  REQUIRED.includes(field) && value !== undefined && !value.trim()

/** What typing changed, as it is stored. A cleared title or prompt is not. */
const changesIn = (edits: Partial<Draft>, stored: Draft) =>
  Object.fromEntries(
    Object.entries(edits).flatMap(([field, value]) => {
      const text = value.trim()
      if (isMissing(field, value) || text === stored[field as keyof Draft])
        return []
      return [[field, field === "tags" ? tagsOf(value) : text]]
    })
  ) as Partial<PromptTemplate>

export const PromptTemplateForm = ({
  initialValues,
  onCreate,
  onEdit
}: PromptTemplateFormProps) => {
  const { t } = useTranslation()
  const stored = draftOf(initialValues)
  /**
   * What was typed stays over the stored row until the field is left. Saving
   * trims, and a field that followed each save lost the space between words.
   */
  const [edits, setEdits] = useState<Partial<Draft>>({})
  const template: Draft = { ...stored, ...edits }
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(pause.current), [])

  const submit = (typed: Partial<Draft>) => {
    clearTimeout(pause.current)
    const changes = changesIn(typed, stored)
    if (Object.keys(changes).length) onEdit?.(changes)
  }

  const edit = (field: keyof Draft, value: string) => {
    const typed = { ...edits, [field]: value }
    setEdits(typed)
    if (onEdit && (field === "userPrompt" || field === "systemPrompt")) {
      clearTimeout(pause.current)
      pause.current = setTimeout(() => submit(typed), SAVE_PAUSE_MS)
    }
  }

  /** A required field left empty stays empty, marked, with its old text kept. */
  const save = () => {
    if (!onEdit) return
    submit(edits)
    setEdits(
      Object.fromEntries(
        Object.entries(edits).filter(([field, value]) =>
          isMissing(field, value)
        )
      )
    )
  }

  const isBlank = (field: keyof Draft): boolean =>
    onEdit !== undefined && isMissing(field, edits[field])

  const create = () => {
    const tags = tagsOf(template.tags)
    onCreate?.({
      id: crypto.randomUUID(),
      title: template.title.trim(),
      description: template.description.trim() || undefined,
      category: template.category.trim() || undefined,
      userPrompt: template.userPrompt.trim(),
      systemPrompt: template.systemPrompt.trim() || undefined,
      tags: tags.length ? tags : undefined
    })
    setEdits({})
  }

  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="title">{t("settings.prompts.form.title")}</Label>
          <Input
            id="title"
            placeholder={t("settings.prompts.form.title_placeholder")}
            value={template.title}
            onChange={(e) => edit("title", e.target.value)}
            onBlur={save}
            aria-invalid={isBlank("title") || undefined}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="category">
            {t("settings.prompts.form.category")}
          </Label>
          <Input
            id="category"
            placeholder={t("settings.prompts.form.category_placeholder")}
            value={template.category}
            onChange={(e) => edit("category", e.target.value)}
            onBlur={save}
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="description">
          {t("settings.prompts.form.description")}
        </Label>
        <Input
          id="description"
          placeholder={t("settings.prompts.form.description_placeholder")}
          value={template.description}
          onChange={(e) => edit("description", e.target.value)}
          onBlur={save}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="tags">{t("settings.prompts.form.tags")}</Label>
        <Input
          id="tags"
          placeholder={t("settings.prompts.form.tags_placeholder")}
          value={template.tags}
          onChange={(e) => edit("tags", e.target.value)}
          onBlur={save}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="system-prompt">
          {t("settings.prompts.form.system_prompt")}
        </Label>
        <Textarea
          id="system-prompt"
          rows={3}
          value={template.systemPrompt}
          onChange={(e) => edit("systemPrompt", e.target.value)}
          onBlur={save}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="user-prompt">
          {t("settings.prompts.form.user_prompt")}
        </Label>
        <Textarea
          id="user-prompt"
          placeholder={t("settings.prompts.form.user_prompt_placeholder")}
          rows={4}
          value={template.userPrompt}
          onChange={(e) => edit("userPrompt", e.target.value)}
          onBlur={save}
          aria-invalid={isBlank("userPrompt") || undefined}
        />
      </div>
      {onCreate && (
        <Button
          onClick={create}
          disabled={!template.title.trim() || !template.userPrompt.trim()}
          className="w-full">
          <Plus className="icon-xs" />
          {t("settings.prompts.form.create_button")}
        </Button>
      )}
    </div>
  )
}
