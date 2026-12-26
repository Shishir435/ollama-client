import { useState } from "react"
import { useTranslation } from "react-i18next"
import { SettingsRowSurface, SettingsSwitch } from "@/components/settings"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"
import { Progress } from "@/components/ui/progress"
import type { ChatImportState } from "@/features/privacy/hooks/use-chat-import"
import { useSetting } from "@/hooks/use-setting"
import type { ChatImportCounts } from "@/lib/chat-import/run-import"
import {
  MAX_CHAT_BYTES,
  MAX_CHAT_NODES,
  MAX_JSON_BYTES,
  MAX_ZIP_BYTES,
  PLACEHOLDER_KINDS,
  SKIP_REASONS
} from "@/lib/chat-import/types"
import { SETTINGS } from "@/lib/storage/settings"

const SOURCE_NAMES = { "open-webui": "Open WebUI", chatgpt: "ChatGPT" } as const
const MEGABYTE = 1024 * 1024

const LIMITS = {
  chatMb: MAX_CHAT_BYTES / MEGABYTE,
  messages: MAX_CHAT_NODES.toLocaleString(),
  zipMb: MAX_ZIP_BYTES / MEGABYTE,
  jsonMb: (MAX_JSON_BYTES / MEGABYTE).toLocaleString()
}

const CountRow = ({
  label,
  value,
  detail = false
}: {
  label: string
  value: number
  detail?: boolean
}) => (
  <div
    className={
      detail
        ? "flex justify-between gap-4 ps-3 text-xs text-muted-foreground"
        : "flex justify-between gap-4 text-sm"
    }>
    <dt>{label}</dt>
    <dd className="tabular-nums">{value.toLocaleString()}</dd>
  </div>
)

const Counts = ({ counts }: { counts: ChatImportCounts }) => {
  const { t } = useTranslation()
  const skipped = SKIP_REASONS.filter((reason) => counts.skipped[reason] > 0)
  const left = PLACEHOLDER_KINDS.filter((kind) => counts.placeholders[kind] > 0)
  const total = (values: number[]) => values.reduce((sum, n) => sum + n, 0)
  return (
    <dl className="space-y-1.5" data-testid="chat-import-counts">
      <CountRow
        label={t("settings.chat_import.count.chats")}
        value={counts.chats}
      />
      <CountRow
        label={t("settings.chat_import.count.messages")}
        value={counts.messages}
      />
      {counts.duplicates > 0 && (
        <CountRow
          label={t("settings.chat_import.count.duplicates")}
          value={counts.duplicates}
        />
      )}
      {skipped.length > 0 && (
        <CountRow
          label={t("settings.chat_import.count.skipped")}
          value={total(Object.values(counts.skipped))}
        />
      )}
      {skipped.map((reason) => (
        <CountRow
          key={reason}
          detail
          label={t(`settings.chat_import.skipped.${reason}`, LIMITS)}
          value={counts.skipped[reason]}
        />
      ))}
      {left.length > 0 && (
        <CountRow
          label={t("settings.chat_import.count.left_out")}
          value={total(Object.values(counts.placeholders))}
        />
      )}
      {left.map((kind) => (
        <CountRow
          key={kind}
          detail
          label={t(`settings.chat_import.left_out.${kind}`)}
          value={counts.placeholders[kind]}
        />
      ))}
    </dl>
  )
}

interface ChatImportDialogProps {
  state: ChatImportState
  onStart: (memory: boolean) => void
  onCancel: () => void
}

/** What a picked chat export holds, then the import itself. */
export const ChatImportDialog = ({
  state,
  onStart,
  onCancel
}: ChatImportDialogProps) => {
  const { t } = useTranslation()
  const [memoryEnabled] = useSetting(SETTINGS.MEMORY_ENABLED)
  const [addToMemory, setAddToMemory] = useState(false)
  if (state.step === "idle" || state.step === "opening") return null

  const canImport = state.step === "review" && state.found.chats > 0
  const copy =
    state.step === "done"
      ? state.outcome.ended
      : state.step === "review" && !canImport
        ? "nothing"
        : state.step
  const counts =
    state.step === "review"
      ? state.found
      : state.step === "done"
        ? state.outcome
        : null

  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(`settings.chat_import.title.${copy}`, {
              source: SOURCE_NAMES[counts?.source ?? "chatgpt"]
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {state.step === "error"
              ? t(`settings.chat_import.error.${state.code}`, LIMITS)
              : t(`settings.chat_import.description.${copy}`)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {(state.step === "reading" || state.step === "importing") && (
          <Progress
            value={state.progress}
            aria-label={t(`settings.chat_import.title.${state.step}`)}
          />
        )}
        {counts && <Counts counts={counts} />}
        {canImport && memoryEnabled && (
          <SettingsRowSurface>
            <SettingsSwitch
              id="chat-import-memory"
              label={t("settings.chat_import.memory.label")}
              description={t("settings.chat_import.memory.description")}
              checked={addToMemory}
              onCheckedChange={setAddToMemory}
            />
          </SettingsRowSurface>
        )}
        <AlertDialogFooter>
          {canImport ? (
            <>
              <AlertDialogAction variant="outline" onClick={onCancel}>
                {t("common.cancel")}
              </AlertDialogAction>
              <AlertDialogAction
                onClick={() => onStart(memoryEnabled && addToMemory)}>
                {t("settings.chat_import.confirm")}
              </AlertDialogAction>
            </>
          ) : (
            <AlertDialogAction variant="outline" onClick={onCancel}>
              {state.step === "reading"
                ? t("common.cancel")
                : state.step === "importing"
                  ? t("settings.chat_import.stop")
                  : t("common.close")}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
