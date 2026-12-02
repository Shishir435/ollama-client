import {
  CircleCheck,
  Download,
  Globe,
  Library,
  Loader2,
  type LucideIcon,
  MessageSquare,
  Palette,
  Plug,
  RefreshCcw,
  Search,
  Settings,
  ShieldCheck,
  ThumbsUp,
  Volume2
} from "lucide-react"
import { createElement } from "react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import {
  ConfirmActionDialog,
  SettingsCard,
  SettingsRow,
  StatusAlert
} from "@/components/settings"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { useBackupExport } from "@/features/privacy/hooks/use-backup-export"
import { useResetAppStorage } from "@/hooks/use-reset-app-storage"
import { readAndClearResetFailure } from "@/lib/app-reset"
import { USER_RESET_MODULES } from "@/lib/get-all-reset-keys"

const MODULE_ICONS: Record<(typeof USER_RESET_MODULES)[number], LucideIcon> = {
  APP_SETTINGS: Settings,
  PROVIDER: Library,
  THEME: Palette,
  BROWSER: Globe,
  TTS: Volume2,
  WEB_SEARCH: Search,
  CONNECTORS: Plug,
  TOOLS: ShieldCheck,
  FEEDBACK: ThumbsUp
}

/** i18n key segment under `settings.reset.modules` for each listed module. */
const MODULE_COPY_KEYS: Record<(typeof USER_RESET_MODULES)[number], string> = {
  APP_SETTINGS: "app_settings",
  PROVIDER: "provider",
  THEME: "theme",
  BROWSER: "browser",
  TTS: "tts",
  WEB_SEARCH: "web_search",
  CONNECTORS: "connectors",
  TOOLS: "tools",
  FEEDBACK: "feedback"
}

export const ResetStorage = () => {
  const { t } = useTranslation()
  const reset = useResetAppStorage()
  const [open, setOpen] = useState(false)
  const [isResetting, setIsResetting] = useState(false)
  const [showFailureNotice, setShowFailureNotice] = useState(false)
  const [typedConfirmation, setTypedConfirmation] = useState("")
  const { exporting, exportBackup } = useBackupExport()
  const confirmWord = t("settings.reset.dialog.confirm_word")
  const confirmationMatches =
    typedConfirmation.trim().toLocaleLowerCase() ===
    confirmWord.toLocaleLowerCase()

  /**
   * A destructive reset runs in the background after a self-reload; if it
   * failed there, a one-shot record survives the restart. Surface it here.
   */
  useEffect(() => {
    void readAndClearResetFailure().then((failure) => {
      if (!failure) return
      setShowFailureNotice(true)
    })
  }, [])

  const handleResetAll = async () => {
    if (isResetting || exporting) return
    setIsResetting(true)
    setShowFailureNotice(false)
    try {
      /**
       * Scheduling persists a flag and restarts the extension; the dialog
       * stays up with a spinner for the brief moment before the reload.
       */
      const outcome = await reset("all")
      if (outcome.ok) {
        setOpen(false)
        return
      }
      /**
       * Scheduling itself failed; keep the dialog closed but show why the
       * data was not cleared instead of silently looking done.
       */
      setOpen(false)
      setShowFailureNotice(true)
    } finally {
      setIsResetting(false)
    }
  }

  return (
    <SectionStack>
      <SettingsCard
        icon={RefreshCcw}
        focusId="reset-settings"
        title={t("settings.reset.title")}
        description={t("settings.reset.description")}>
        {showFailureNotice && (
          <StatusAlert
            variant="destructive"
            icon={RefreshCcw}
            title={t("settings.reset.failure_notice.title")}
            description={t("settings.reset.failure_notice.description")}
          />
        )}
        <div className="divide-y divide-border">
          {USER_RESET_MODULES.map((module) => (
            <ModuleResetItem
              key={module}
              module={module}
              reset={reset}
              onFailure={() => setShowFailureNotice(true)}
            />
          ))}
          <DeleteChatsItem
            reset={reset}
            onFailure={() => setShowFailureNotice(true)}
          />
        </div>

        <Separator />

        <div
          data-settings-focus="true"
          data-settings-focus-id="reset-danger-zone">
          <StatusAlert
            variant="destructive"
            icon={RefreshCcw}
            title={t("settings.reset.danger_zone.title")}
            description={t("settings.reset.danger_zone.description")}
            actions={
              <Button
                variant="destructive"
                className="w-full sm:w-auto"
                disabled={isResetting}
                onClick={() => setOpen(true)}>
                {isResetting && <Loader2 className="icon-md animate-spin" />}
                {t("settings.reset.danger_zone.button")}
              </Button>
            }
          />
        </div>
      </SettingsCard>
      <ConfirmActionDialog
        open={open}
        onOpenChange={(next) => {
          if (isResetting || exporting) return
          if (!next) setTypedConfirmation("")
          setOpen(next)
        }}
        title={t("settings.reset.dialog.title")}
        description={t("settings.reset.dialog.description")}
        confirmLabel={t("settings.reset.dialog.confirm")}
        cancelLabel={t("settings.reset.dialog.cancel")}
        destructive
        busy={isResetting}
        confirmDisabled={!confirmationMatches || exporting}
        onConfirm={handleResetAll}>
        <div className="space-y-3">
          <Button
            type="button"
            variant="outline"
            disabled={exporting || isResetting}
            onClick={() => void exportBackup()}>
            {exporting ? (
              <Loader2 className="icon-md animate-spin" />
            ) : (
              <Download className="icon-md" />
            )}
            {t("settings.reset.dialog.export_first")}
          </Button>
          <div className="space-y-1.5">
            <Label htmlFor="reset-confirm-input">
              {t("settings.reset.dialog.type_to_confirm", {
                word: confirmWord
              })}
            </Label>
            <Input
              id="reset-confirm-input"
              value={typedConfirmation}
              autoComplete="off"
              onChange={(event) => setTypedConfirmation(event.target.value)}
            />
          </div>
        </div>
      </ConfirmActionDialog>
    </SectionStack>
  )
}

/** Tracks one reset request so a second click can't start another. */
const useResetRequest = ({
  reset,
  onFailure
}: {
  reset: (key: string) => Promise<{ ok: boolean }>
  onFailure: () => void
}) => {
  const [resetState, setResetState] = useState<"idle" | "working" | "done">(
    "idle"
  )

  const run = async (module: string) => {
    if (resetState !== "idle") return
    setResetState("working")
    try {
      const outcome = await reset(module)
      if (!outcome.ok) {
        onFailure()
        setResetState("idle")
        return
      }
      /**
       * Stays until dismissed: a result that vanishes on a timer cannot be
       * read by someone who looked away.
       */
      setResetState("done")
    } catch {
      onFailure()
      setResetState("idle")
    }
  }

  return { resetState, setResetState, run }
}

const ResetDoneNotice = ({ onDismiss }: { onDismiss: () => void }) => {
  const { t } = useTranslation()
  return (
    <output className="flex items-center gap-2">
      <span className="flex items-center gap-1.5 text-sm text-status-success-text">
        <CircleCheck className="icon-md" />
        {t("settings.reset.done")}
      </span>
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        {t("settings.reset.dismiss")}
      </Button>
    </output>
  )
}

const ModuleResetItem = ({
  module,
  reset,
  onFailure
}: {
  module: (typeof USER_RESET_MODULES)[number]
  reset: (key: string) => Promise<{ ok: boolean }>
  onFailure: () => void
}) => {
  const { t } = useTranslation()
  const { resetState, setResetState, run } = useResetRequest({
    reset,
    onFailure
  })
  const [confirmOpen, setConfirmOpen] = useState(false)
  const ModuleIcon = MODULE_ICONS[module]
  const copyKey = MODULE_COPY_KEYS[module]
  const name = t(`settings.reset.modules.${copyKey}.title`)

  return (
    <>
      <SettingsRow
        focusId={`reset-${module.toLowerCase().replace(/_/g, "-")}`}
        leading={createElement(ModuleIcon, {
          className: "icon-md shrink-0 text-muted-foreground"
        })}
        label={name}
        description={t(`settings.reset.modules.${copyKey}.description`)}
        control={
          resetState === "done" ? (
            <ResetDoneNotice onDismiss={() => setResetState("idle")} />
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={resetState !== "idle"}
              aria-label={t("settings.reset.reset_named", { module: name })}
              onClick={() => setConfirmOpen(true)}>
              {t("settings.reset.reset_button")}{" "}
              {resetState === "working" && (
                <Loader2 className="icon-md animate-spin" />
              )}
            </Button>
          )
        }
      />
      <ConfirmActionDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("settings.reset.module_dialog.title", { module: name })}
        description={t("settings.reset.module_dialog.description")}
        confirmLabel={t("settings.reset.module_dialog.confirm")}
        destructive
        onConfirm={() => {
          setConfirmOpen(false)
          void run(module)
        }}
      />
    </>
  )
}

/**
 * Deleting every chat is the one row here that destroys the user's own
 * content, so it is named for what it does and asks for the same typed
 * confirmation, and offers the same backup, as erasing everything.
 */
const DeleteChatsItem = ({
  reset,
  onFailure
}: {
  reset: (key: string) => Promise<{ ok: boolean }>
  onFailure: () => void
}) => {
  const { t } = useTranslation()
  const { resetState, setResetState, run } = useResetRequest({
    reset,
    onFailure
  })
  const { exporting, exportBackup } = useBackupExport()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [typed, setTyped] = useState("")
  const confirmWord = t("settings.reset.chat_dialog.confirm_word")
  const matches =
    typed.trim().toLocaleLowerCase() === confirmWord.toLocaleLowerCase()

  const close = () => {
    setTyped("")
    setConfirmOpen(false)
  }

  return (
    <>
      <SettingsRow
        focusId="reset-chat-sessions"
        leading={createElement(MessageSquare, {
          className: "icon-md shrink-0 text-muted-foreground"
        })}
        label={t("settings.reset.modules.chat_sessions.title")}
        description={t("settings.reset.modules.chat_sessions.description")}
        control={
          resetState === "done" ? (
            <ResetDoneNotice onDismiss={() => setResetState("idle")} />
          ) : (
            <Button
              size="sm"
              variant="destructive"
              disabled={resetState !== "idle"}
              onClick={() => setConfirmOpen(true)}>
              {t("settings.reset.chat_dialog.button")}{" "}
              {resetState === "working" && (
                <Loader2 className="icon-md animate-spin" />
              )}
            </Button>
          )
        }
      />
      <ConfirmActionDialog
        open={confirmOpen}
        onOpenChange={(next) => {
          if (exporting) return
          if (!next) setTyped("")
          setConfirmOpen(next)
        }}
        title={t("settings.reset.chat_dialog.title")}
        description={t("settings.reset.chat_dialog.description")}
        confirmLabel={t("settings.reset.chat_dialog.confirm")}
        destructive
        confirmDisabled={!matches || exporting}
        onConfirm={() => {
          close()
          void run("CHAT_SESSIONS")
        }}>
        <div className="space-y-3">
          <Button
            type="button"
            variant="outline"
            disabled={exporting}
            onClick={() => void exportBackup()}>
            {exporting ? (
              <Loader2 className="icon-md animate-spin" />
            ) : (
              <Download className="icon-md" />
            )}
            {t("settings.reset.dialog.export_first")}
          </Button>
          <div className="space-y-1.5">
            <Label htmlFor="delete-chats-confirm-input">
              {t("settings.reset.dialog.type_to_confirm", {
                word: confirmWord
              })}
            </Label>
            <Input
              id="delete-chats-confirm-input"
              value={typed}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        </div>
      </ConfirmActionDialog>
    </>
  )
}
