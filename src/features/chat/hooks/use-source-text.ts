import { useTranslation } from "react-i18next"
import {
  type AnswerSource,
  type AnswerSourceKind,
  sourceHost,
  sourceName
} from "@/features/chat/lib/answer-sources"

const KIND_LABEL_KEYS: Record<AnswerSourceKind, string> = {
  tab: "chat.sources.kind_tab",
  file: "chat.sources.kind_file",
  memory: "chat.sources.kind_memory",
  web: "chat.sources.kind_web"
}

/**
 * What a source is called, a short name for it, and where it is from: its site,
 * or what it is.
 */
export const useSourceText = (
  source: AnswerSource
): { title: string; name: string; origin: string } => {
  const { t } = useTranslation()
  const title = source.titleKey ? t(source.titleKey) : source.title
  return {
    title,
    name: sourceName(title, source.url),
    origin: sourceHost(source.url) ?? t(KIND_LABEL_KEYS[source.kind])
  }
}
