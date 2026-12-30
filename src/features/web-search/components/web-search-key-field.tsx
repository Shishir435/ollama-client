import { useState } from "react"
import { useTranslation } from "react-i18next"
import { SecretKeyField } from "@/components/forms"
import { toast } from "@/hooks/use-toast"
import type { WebSearchProviderId } from "@/lib/tools/web-search"
import {
  searchKeyOf,
  useWebSearchConfig,
  withSearchKey
} from "../stores/web-search-config-store"
import {
  queueWebSearchKeyRemoval,
  undoWebSearchKeyRemoval,
  usePendingWebSearchKeyRemoval
} from "../stores/web-search-key-removal"

/** The saved key of one search provider, whether or not it is the one in use. */
export const WebSearchKeyField = ({
  id,
  provider
}: {
  id: string
  provider: WebSearchProviderId
}) => {
  const { t } = useTranslation()
  const { config, updateConfig } = useWebSearchConfig()
  const removing = usePendingWebSearchKeyRemoval()
  const saved = searchKeyOf(config, provider)
  /**
   * The key as it stood before the first keystroke of an edit, so Cancel can
   * put it back: typing saves as it goes, which would otherwise leave the
   * half-typed text as the stored key.
   */
  const [beforeEdit, setBeforeEdit] = useState<string | null>(null)
  const save = (key: string) =>
    updateConfig(withSearchKey(config, provider, key))

  return (
    <SecretKeyField
      id={id}
      stored={Boolean(beforeEdit ?? saved)}
      value={saved}
      onChange={(key) => {
        if (beforeEdit === null) setBeforeEdit(saved)
        save(key)
      }}
      /**
       * Queued for a few seconds with an Undo, so one stray click cannot delete
       * a credential the user would have to fetch again. The wait and the write
       * belong to the key-removal store, which outlives this field.
       */
      onRemove={() => {
        setBeforeEdit(null)
        queueWebSearchKeyRemoval(provider, () =>
          toast({ title: t("settings.write_failed"), variant: "destructive" })
        )
      }}
      removePending={removing === provider}
      removePendingLabel={t("settings.web_search.api_key.remove_pending")}
      onUndoRemove={undoWebSearchKeyRemoval}
      onCancelReplace={() => {
        if (beforeEdit !== null) save(beforeEdit)
        setBeforeEdit(null)
      }}
    />
  )
}
