import { Keyboard, RotateCcw, Search, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { SettingsCard } from "@/components/settings"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { useToast } from "@/hooks/use-toast"
import { isChromiumBased, isEdge } from "@/lib/browser-api"
import { cn } from "@/lib/class-names"
import {
  DEFAULT_SHORTCUTS,
  type Shortcut,
  type ShortcutAction,
  useShortcutStore
} from "@/stores/shortcut-store"

const CATEGORY_LABEL_KEYS = {
  navigation: "settings.shortcuts.categories.navigation",
  actions: "settings.shortcuts.categories.actions",
  toggles: "settings.shortcuts.categories.toggles"
} as const

const MODIFIER_KEYS = ["Control", "Alt", "Meta", "Shift"]

const shortcutFocusId = (id: ShortcutAction) =>
  `shortcut-${id.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}`

const isPlainEscape = (event: KeyboardEvent): boolean =>
  event.key === "Escape" &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey

const getShortcutModifiers = (
  event: KeyboardEvent,
  isMac: boolean
): string[] => {
  const modifiers: string[] = []
  if (event.metaKey && isMac) modifiers.push("Mod")
  if (event.ctrlKey && !isMac) modifiers.push("Mod")
  if (event.ctrlKey && isMac) modifiers.push("Ctrl")
  if (event.altKey) modifiers.push("Alt")
  if (event.shiftKey) modifiers.push("Shift")
  return modifiers
}

const normalizeShortcutKey = (event: KeyboardEvent): string => {
  if (event.altKey && event.code.startsWith("Key")) {
    return event.code.replace("Key", "")
  }
  if (event.altKey && event.code.startsWith("Digit")) {
    return event.code.replace("Digit", "")
  }

  const keyNames: Record<string, string> = {
    " ": "Space",
    Escape: "Escape",
    Delete: "Delete",
    Backspace: "Backspace"
  }
  const namedKey = keyNames[event.key]
  if (namedKey) return namedKey
  return event.key.length === 1 ? event.key.toUpperCase() : event.key
}

export const ShortcutsSettings = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const {
    shortcuts,
    updateShortcut,
    resetShortcut,
    resetShortcuts,
    hasConflict
  } = useShortcutStore()

  // Browsers don't allow extensions to open chrome://extensions/shortcuts (or
  // about:addons) programmatically, so we copy the URL and let the user paste it.
  const browserShortcutsUrl = isChromiumBased()
    ? `${isEdge() ? "edge" : "chrome"}://extensions/shortcuts`
    : "about:addons"
  const copyBrowserShortcutsUrl = () => {
    navigator.clipboard
      ?.writeText(browserShortcutsUrl)
      .then(() =>
        toast({ description: t("settings.shortcuts.browser.copied") })
      )
      .catch(() => {})
  }
  const [recordingAction, setRecordingAction] = useState<ShortcutAction | null>(
    null
  )
  const [searchQuery, setSearchQuery] = useState("")
  const [conflictWarning, setConflictWarning] = useState<string | null>(null)

  const isMac = navigator.platform.toUpperCase().indexOf("MAC") >= 0

  // Filter shortcuts based on search query
  const filteredShortcuts = useMemo(() => {
    if (!searchQuery.trim()) return shortcuts
    const query = searchQuery.toLowerCase()
    const filtered: Partial<Record<ShortcutAction, Shortcut>> = {}
    for (const [action, shortcut] of Object.entries(shortcuts)) {
      const label = t(shortcut.label).toLowerCase()
      const desc = t(shortcut.description).toLowerCase()
      if (
        label.includes(query) ||
        desc.includes(query) ||
        shortcut.key.toLowerCase().includes(query)
      ) {
        filtered[action as ShortcutAction] = shortcut
      }
    }
    return filtered as Record<ShortcutAction, Shortcut>
  }, [shortcuts, searchQuery, t])

  // Group shortcuts by category
  const groupedShortcuts = useMemo(() => {
    const groups: Record<string, Shortcut[]> = {
      navigation: [],
      actions: [],
      toggles: []
    }
    for (const shortcut of Object.values(filteredShortcuts)) {
      if (groups[shortcut.category]) {
        groups[shortcut.category].push(shortcut)
      }
    }
    return groups
  }, [filteredShortcuts])

  useEffect(() => {
    if (!recordingAction) return

    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()

      if (MODIFIER_KEYS.includes(event.key)) return
      if (isPlainEscape(event)) {
        setConflictWarning(null)
        setRecordingAction(null)
        return
      }

      const modifiers = getShortcutModifiers(event, isMac)
      /**
       * A bare letter would fire while the user types in the chat box, and
       * Shift only changes the letter. Stay in recording so they can retry.
       */
      if (!modifiers.some((modifier) => modifier !== "Shift")) {
        setConflictWarning(t("settings.shortcuts.needs_modifier"))
        return
      }

      const newShortcut = [...modifiers, normalizeShortcutKey(event)].join("+")
      const conflictAction = hasConflict(newShortcut, recordingAction)
      if (conflictAction) {
        setConflictWarning(
          t("settings.shortcuts.conflict", {
            label: t(shortcuts[conflictAction].label)
          })
        )
        return
      }

      setConflictWarning(null)
      updateShortcut(recordingAction, newShortcut)
      setRecordingAction(null)
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [recordingAction, updateShortcut, isMac, hasConflict, shortcuts, t])

  const formatKey = (key: string) => {
    if (key === "Mod") return isMac ? "⌘" : "Ctrl"
    if (key === "Shift") return "⇧"
    if (key === "Alt") return isMac ? "⌥" : "Alt"
    if (key === "Ctrl") return "⌃"
    if (key === "Enter") return "↵"
    if (key === "Space") return "Space"
    if (key === "Escape") return "Esc"
    if (key === "Delete") return "Del"
    if (key === "Backspace") return "⌫"
    return key
  }

  const renderShortcutKeys = (shortcutStr: string) => {
    const keys = shortcutStr.split("+")
    return (
      <div className="flex items-center gap-1">
        {keys.map((key) => (
          <Kbd key={`${shortcutStr}-${key}`}>{formatKey(key)}</Kbd>
        ))}
      </div>
    )
  }

  const hasAnyModifications = Object.values(shortcuts).some(
    (s) => s.key !== DEFAULT_SHORTCUTS[s.id].defaultKey
  )

  return (
    <SettingsCard
      icon={Keyboard}
      focusId="keyboard-shortcuts"
      title={t("settings.shortcuts.title")}
      description={t("settings.shortcuts.description")}>
      {/* Browser-level command pointer (v0.11.1 / F2). The browser owns these
          bindings, so they can't be rebound from this page. */}
      <div
        data-settings-focus-id="browser-shortcuts"
        className="rounded-control border border-border-strong bg-surface-sunken px-3 py-2.5">
        <p className="text-sm font-medium">
          {t("settings.shortcuts.browser.title")}
        </p>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {t("settings.shortcuts.browser.description")}
        </p>
        <div className="mt-2 flex items-center gap-2">
          <code className="rounded bg-muted px-2 py-1 text-xs">
            {browserShortcutsUrl}
          </code>
          <Button variant="outline" size="sm" onClick={copyBrowserShortcutsUrl}>
            {t("settings.shortcuts.browser.copy")}
          </Button>
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 icon-md -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder={t("settings.shortcuts.search_placeholder")}
          aria-label={t("settings.shortcuts.search_placeholder")}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-9"
        />
      </div>

      {/* Conflict warning */}
      {recordingAction && conflictWarning && (
        <div
          role="alert"
          className="rounded-control bg-tint-danger px-3 py-2 text-sm text-destructive">
          {conflictWarning}
        </div>
      )}

      {/* Shortcuts list */}
      <div className="space-y-6">
        {(["navigation", "actions", "toggles"] as const).map((category) => {
          const categoryShortcuts = groupedShortcuts[category]
          if (categoryShortcuts.length === 0) return null

          return (
            <div key={category}>
              <h4 className="mb-2 text-xs font-medium text-muted-foreground">
                {t(CATEGORY_LABEL_KEYS[category])}
              </h4>
              <div className="space-y-1">
                {categoryShortcuts.map((shortcut) => {
                  const isRecording = recordingAction === shortcut.id
                  const isModified =
                    shortcut.key !== DEFAULT_SHORTCUTS[shortcut.id].defaultKey

                  return (
                    <div
                      key={shortcut.id}
                      data-settings-focus="true"
                      data-settings-focus-id={shortcutFocusId(shortcut.id)}
                      className={cn(
                        "group flex items-center gap-2 rounded-control pr-2 transition-colors hover:bg-state-hover",
                        isRecording && "bg-accent ring-2 ring-primary"
                      )}>
                      <button
                        type="button"
                        aria-pressed={isRecording}
                        className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-control px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        onClick={() => {
                          if (!isRecording) {
                            setConflictWarning(null)
                            setRecordingAction(shortcut.id)
                          }
                        }}>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium">
                            {t(shortcut.label)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {t(shortcut.description)}
                          </div>
                        </div>
                        {isRecording ? (
                          <span className="animate-pulse text-sm text-primary motion-reduce:animate-none">
                            {t("settings.shortcuts.recording")}
                          </span>
                        ) : (
                          renderShortcutKeys(shortcut.key)
                        )}
                      </button>
                      {isModified && !isRecording && (
                        <TooltipActionButton
                          variant="ghost"
                          size="icon"
                          className="size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                          label={t("settings.shortcuts.reset_to_default")}
                          icon={<X className="icon-xs" />}
                          onClick={() => resetShortcut(shortcut.id)}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {/* Reset all */}
      {hasAnyModifications && (
        <div className="flex justify-end border-t pt-4">
          <Button variant="outline" size="sm" onClick={resetShortcuts}>
            <RotateCcw className="mr-2 icon-xs" />
            {t("settings.shortcuts.reset_all")}
          </Button>
        </div>
      )}
    </SettingsCard>
  )
}
