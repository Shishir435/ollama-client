import { RpcMethod } from "@ollama-client/contracts/rpc"
import {
  BookOpen,
  Bot,
  Brain,
  FileText,
  Github,
  HardDrive,
  Lock,
  MessageSquare,
  MousePointerClick
} from "lucide-react"
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react"
import { useTranslation } from "react-i18next"
import {
  AppShell,
  PageBody,
  PageContainer,
  PageHeader
} from "@/components/layout"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import {
  SettingsDisclosureControl,
  SettingsDisclosureProvider
} from "@/components/settings/settings-disclosure"
import { SettingsMobileNav } from "@/components/settings/settings-mobile-nav"
import { SettingsSearch } from "@/components/settings/settings-search"
import {
  type NavSection,
  SettingsSidebar
} from "@/components/settings/settings-sidebar"
import { SocialLinkButton } from "@/components/social-link-button"
import { ThemeToggle } from "@/components/theme-toggle"
import {
  getSettingsEntry,
  getSettingsEntryLevel,
  isSettingsLevel,
  isSettingsTab,
  maxSettingsLevel,
  resolveSettingsTab,
  type SettingsLevel,
  type SettingsTab,
  settingsLevelIncludes
} from "@/features/settings/settings-registry"
import type { SettingsSearchRecord } from "@/features/settings/settings-search-index"
import {
  hasUnsavedSettings,
  useHasUnsavedSettings,
  useUnsavedChangesStore
} from "@/features/settings/stores/unsaved-changes-store"
import { useToast } from "@/hooks/use-toast"
import { HIGHLIGHT_FOCUS_DELAY_MS } from "@/lib/constants"
import { SOCIAL_LINKS } from "@/lib/constants-ui"
import { isAppError } from "@/lib/error-utils"
import { isMacPlatform } from "@/lib/platform"
import { motionSafeScrollBehavior } from "@/lib/reduced-motion"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import GeneralSettingsTab from "@/options/components/tabs/general-settings-tab"
import { PRIVACY_SECTION_IDS } from "@/options/components/tabs/privacy-section-ids"
import { extensionRpcClient } from "@/protocol/extension-client"

const ModelsSettingsTab = lazy(
  () => import("@/options/components/tabs/models-settings-tab")
)
const BrowserSettingsTab = lazy(
  () => import("@/options/components/tabs/browser-settings-tab")
)
/**
 * Read inline so Firefox, which has no agent, drops the tab and its chunk.
 */
const AgentSettingsTab =
  typeof __AGENT_PREVIEW_ENABLED__ !== "undefined" && __AGENT_PREVIEW_ENABLED__
    ? lazy(() => import("@/options/components/tabs/agent-settings-tab"))
    : undefined
const KnowledgeSettingsTab = lazy(
  () => import("@/options/components/tabs/knowledge-settings-tab")
)
const PrivacySettingsTab = lazy(
  () => import("@/options/components/tabs/privacy-settings-tab")
)
const HelpSettingsTab = lazy(
  () => import("@/options/components/tabs/help-settings-tab")
)

/**
 * The tab the URL asks for, if any. The registry's tab for a deep-linked
 * focus id wins over a stale `tab`, so links survive a control moving tabs.
 */
const readLinkedTab = (): SettingsTab | undefined => {
  if (typeof window === "undefined") return undefined
  const params = new URLSearchParams(window.location.search)
  const requestedTab = params.get("tab")?.replace(/^"+|"+$/g, "")
  const focusId = params.get("focus")?.replace(/^"+|"+$/g, "")
  const entryTab = focusId ? getSettingsEntry(focusId)?.tab : undefined
  const resolvedTab = entryTab || resolveSettingsTab(requestedTab)
  return resolvedTab === "agent" && !AgentSettingsTab ? "general" : resolvedTab
}

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLInputElement)

export const SettingsPage = () => {
  const { t } = useTranslation()
  const { toast } = useToast()
  const desktopSearchRef = useRef<HTMLInputElement>(null)
  const mobileSearchRef = useRef<HTMLInputElement>(null)
  const highlightTimersRef = useRef<Set<number>>(new Set())
  const revealedFocusRef = useRef<string | null>(null)
  const userSelectedLevelRef = useRef(false)
  const hydratedLevelRef = useRef(false)
  const promotedLevelRef = useRef<SettingsLevel>("basic")
  /** Set once the user picks a tab; the no-provider default never overrides it. */
  const tabChosenRef = useRef(false)
  const [settingsLevel, setSettingsLevel] = useState<SettingsLevel>("basic")
  const [activeFocusId, setActiveFocusId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null
    return new URLSearchParams(window.location.search).get("focus")
  })
  const mainRef = useRef<HTMLElement>(null)
  /** Set while a nav entry that points inside a tab (Data & backup) is current. */
  const [anchorNavKey, setAnchorNavKey] = useState<string | null>(null)
  const hasUnsaved = useHasUnsavedSettings()
  /** A navigation held back while a draft is unsaved; run it on "Discard". */
  const [heldNavigation, setHeldNavigation] = useState<(() => void) | null>(
    null
  )
  const [linkedTab] = useState(readLinkedTab)
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    linkedTab ?? "general"
  )

  /**
   * With no usable provider there is nothing to chat with, so the page opens
   * where that gets fixed. "Usable" is what the model menu sees: discovered
   * plus declared models from enabled providers; the listing rejects as a
   * provider failure when every provider failed. A tab named by the URL, or a
   * check that never reached the background, keeps what it had.
   */
  useEffect(() => {
    if (linkedTab) return
    let active = true
    const openProviders = () => {
      if (active && !tabChosenRef.current) setActiveTab("models")
    }
    extensionRpcClient
      .call(RpcMethod.ProvidersListModels, {})
      .then((result) => {
        if (result.models.length === 0) openProviders()
      })
      .catch((error: unknown) => {
        if (isAppError(error) && error.kind === "provider") openProviders()
      })
    return () => {
      active = false
    }
  }, [linkedTab])

  useEffect(() => {
    let active = true
    readSetting(SETTINGS.SETTINGS_LEVEL)
      .then((stored) => {
        if (!active) return
        hydratedLevelRef.current = true
        if (userSelectedLevelRef.current) return

        const storedLevel = isSettingsLevel(stored) ? stored : "basic"
        const reconciledLevel = maxSettingsLevel(
          storedLevel,
          promotedLevelRef.current
        )
        setSettingsLevel(reconciledLevel)
        if (reconciledLevel !== storedLevel) {
          void writeSetting(SETTINGS.SETTINGS_LEVEL, reconciledLevel)
        }
      })
      .catch(() => {
        hydratedLevelRef.current = true
      })
    return () => {
      active = false
    }
  }, [])

  const updateSettingsLevel = useCallback((next: SettingsLevel) => {
    userSelectedLevelRef.current = true
    setSettingsLevel(next)
    void writeSetting(SETTINGS.SETTINGS_LEVEL, next)
  }, [])

  const revealSetting = useCallback(
    (focusId: string) => {
      const required = getSettingsEntryLevel(getSettingsEntry(focusId))
      if (!settingsLevelIncludes(settingsLevel, required)) {
        const promoted = maxSettingsLevel(settingsLevel, required)
        toast({
          title: t("settings.disclosure.promoted", {
            level: t(`settings.disclosure.levels.${promoted}`)
          })
        })
        promotedLevelRef.current = maxSettingsLevel(
          promotedLevelRef.current,
          promoted
        )
        setSettingsLevel(promoted)
        if (hydratedLevelRef.current) {
          void writeSetting(SETTINGS.SETTINGS_LEVEL, promoted)
        }
      }
    },
    [settingsLevel, t, toast]
  )

  useEffect(() => {
    if (!activeFocusId) {
      revealedFocusRef.current = null
      return
    }
    if (revealedFocusRef.current === activeFocusId) return
    revealedFocusRef.current = activeFocusId
    revealSetting(activeFocusId)
  }, [activeFocusId, revealSetting])

  const navSections: NavSection[] = [
    {
      title: t("settings.sections.setup"),
      items: [
        {
          key: "general",
          label: t("settings.tabs.general"),
          icon: MessageSquare
        },
        {
          key: "models",
          label: t("settings.tabs.models"),
          icon: Bot
        },
        {
          key: "knowledge",
          label: t("settings.tabs.context"),
          icon: Brain
        },
        {
          key: "browser",
          label: t("settings.tabs.extraction"),
          icon: FileText
        },
        ...(AgentSettingsTab
          ? [
              {
                key: "agent",
                label: t("settings.tabs.agent"),
                icon: MousePointerClick,
                badge: t("agent.experimental_badge")
              }
            ]
          : [])
      ]
    },
    {
      title: t("settings.sections.privacy"),
      items: [
        {
          key: "privacy",
          label: t("settings.tabs.permissions"),
          icon: Lock
        },
        {
          key: "privacy-backup",
          label: t("settings.tabs.reset"),
          icon: HardDrive,
          target: { tab: "privacy", anchorId: PRIVACY_SECTION_IDS.backup }
        }
      ]
    },
    {
      title: t("settings.sections.more"),
      items: [{ key: "help", label: t("settings.tabs.guides"), icon: BookOpen }]
    }
  ]

  const tabContent: Record<string, ReactNode> = {
    general: <GeneralSettingsTab activeFocusId={activeFocusId} />,
    models: <ModelsSettingsTab activeFocusId={activeFocusId} />,
    browser: <BrowserSettingsTab />,
    ...(AgentSettingsTab ? { agent: <AgentSettingsTab /> } : {}),
    knowledge: <KnowledgeSettingsTab activeFocusId={activeFocusId} />,
    privacy: <PrivacySettingsTab />,
    help: <HelpSettingsTab />
  }

  const allNavItems = navSections.flatMap((s) => s.items)
  const validTabKeys = useMemo(
    () => new Set(allNavItems.map((item) => item.key)),
    [allNavItems]
  )

  const highlightFocus = useCallback((focusId: string) => {
    if (typeof window === "undefined") return

    let attempts = 0
    const maxAttempts = 40
    const scheduleHighlightTimer = (callback: () => void, delay: number) => {
      const timerId = window.setTimeout(() => {
        highlightTimersRef.current.delete(timerId)
        callback()
      }, delay)
      highlightTimersRef.current.add(timerId)
    }

    const highlightWhenReady = () => {
      attempts += 1

      const focusTarget =
        document.getElementById(focusId) ||
        document.querySelector(`[data-settings-focus-id="${focusId}"]`)

      if (!focusTarget) {
        if (attempts < maxAttempts) {
          scheduleHighlightTimer(highlightWhenReady, 50)
        }
        return
      }

      const focusContainer =
        focusTarget.closest("[data-settings-focus='true']") || focusTarget

      focusContainer.scrollIntoView({
        block: "center",
        behavior: motionSafeScrollBehavior()
      })

      focusContainer.classList.add(
        "ring-2",
        "ring-primary",
        "ring-offset-2",
        "ring-offset-background"
      )

      scheduleHighlightTimer(() => {
        focusContainer.classList.remove(
          "ring-2",
          "ring-primary",
          "ring-offset-2",
          "ring-offset-background"
        )
      }, HIGHLIGHT_FOCUS_DELAY_MS)

      if (focusTarget instanceof HTMLElement) {
        focusTarget.focus({ preventScroll: true })
      }
    }

    scheduleHighlightTimer(highlightWhenReady, 0)
  }, [])

  useEffect(
    () => () => {
      for (const timerId of highlightTimersRef.current) {
        window.clearTimeout(timerId)
      }
      highlightTimersRef.current.clear()
    },
    []
  )

  /**
   * Sync the tab into the URL and, when a `?focus` id is present, highlight it
   * once the tab's content mounts.
   */
  useEffect(() => {
    if (typeof window === "undefined") return

    const nextUrl = new URL(window.location.href)
    nextUrl.searchParams.set("tab", activeTab)
    window.history.replaceState({}, "", nextUrl.toString())

    const focusId = nextUrl.searchParams.get("focus")
    if (focusId) highlightFocus(focusId)
  }, [activeTab, highlightFocus])

  /**
   * Search/deep-link navigation to a specific setting. Switching tabs lets the
   * effect above run the highlight; if we're already on the target tab the
   * effect won't re-fire, so highlight directly.
   */
  const navigateToSettingNow = useCallback(
    (record: SettingsSearchRecord) => {
      const targetTab = validTabKeys.has(record.tab) ? record.tab : "general"
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href)
        url.searchParams.set("tab", targetTab)
        url.searchParams.set("focus", record.focusId)
        window.history.replaceState({}, "", url.toString())
      }
      tabChosenRef.current = true
      setAnchorNavKey(null)
      setActiveFocusId(record.focusId)
      revealSetting(record.focusId)
      if (targetTab !== activeTab) {
        setActiveTab(targetTab)
      } else {
        highlightFocus(record.focusId)
      }
    },
    [activeTab, highlightFocus, revealSetting, validTabKeys]
  )

  /**
   * Leaving a tab unmounts its drafts, so a switch away from an unsaved
   * provider form asks first instead of silently dropping the edits.
   */
  const guardedNavigate = useCallback(
    (action: () => void, leavesTab: boolean) => {
      if (leavesTab && hasUnsavedSettings()) setHeldNavigation(() => action)
      else action()
    },
    []
  )

  const navigateToSetting = useCallback(
    (record: SettingsSearchRecord) => {
      const targetTab = validTabKeys.has(record.tab) ? record.tab : "general"
      guardedNavigate(
        () => navigateToSettingNow(record),
        targetTab !== activeTab
      )
    },
    [activeTab, guardedNavigate, navigateToSettingNow, validTabKeys]
  )

  const handleTabChange = useCallback(
    (key: string) => {
      const target = allNavItems.find((item) => item.key === key)?.target
      if (target && isSettingsTab(target.tab)) {
        const tab = target.tab
        guardedNavigate(() => {
          tabChosenRef.current = true
          setAnchorNavKey(key)
          setActiveTab(tab)
          highlightFocus(target.anchorId)
        }, tab !== activeTab)
        return
      }
      if (!isSettingsTab(key) || !validTabKeys.has(key)) return
      guardedNavigate(
        () => {
          tabChosenRef.current = true
          setAnchorNavKey(null)
          setActiveTab(key)
        },
        key !== activeTab || anchorNavKey !== null
      )
    },
    [
      activeTab,
      allNavItems,
      anchorNavKey,
      guardedNavigate,
      highlightFocus,
      validTabKeys
    ]
  )

  const activeNavKey = anchorNavKey ?? activeTab

  useEffect(() => {
    if (!hasUnsaved) return
    const warnBeforeClosing = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warnBeforeClosing)
    return () => window.removeEventListener("beforeunload", warnBeforeClosing)
  }, [hasUnsaved])

  /** A new tab starts at its top, not wherever the last one was scrolled. */
  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 })
  }, [activeTab])

  const githubLink =
    SOCIAL_LINKS.find((link) => link.id === "github")?.href ||
    "https://github.com/Shishir435/ollama-client"

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const pressedMod = isMacPlatform() ? event.metaKey : event.ctrlKey
      if (!pressedMod || event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() !== "k") return
      /**
       * Leave the shortcut to the page's own editors: Ctrl+K inserts a link in
       * rich text and is a common field binding.
       */
      const inSearch =
        event.target === mobileSearchRef.current ||
        event.target === desktopSearchRef.current
      if (isEditableTarget(event.target) && !inSearch) return

      event.preventDefault()
      const refs = [mobileSearchRef, desktopSearchRef]
      const visibleSearch =
        refs.find((ref) => ref.current && ref.current.offsetParent !== null)
          ?.current ??
        desktopSearchRef.current ??
        mobileSearchRef.current
      visibleSearch?.focus()
      visibleSearch?.select()
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [])

  return (
    <SettingsDisclosureProvider level={settingsLevel}>
      <AppShell>
        <PageHeader className="z-50">
          <PageContainer className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 bg-surface-chat px-4 py-4 sm:px-6 lg:px-8">
            <h1 className="col-start-1 row-start-1 min-w-0 text-2xl font-semibold tracking-tight">
              {t("settings.page.title")}
            </h1>
            <p className="col-span-2 row-start-2 min-w-0 text-sm text-muted-foreground">
              {t("settings.page.description")}
            </p>
            <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-2">
              <SocialLinkButton
                href={githubLink}
                icon={Github}
                buttonVariant="ghost"
                size="compact"
                iconSize={16}
                iconOnly
                showShadow={false}
                label={t("social.github")}
                aria-label={t("common.social.visit_profile", {
                  platform: t("social.github")
                })}
              />
              <ThemeToggle showText={false} />
            </div>
          </PageContainer>
        </PageHeader>

        <PageContainer className="flex min-h-0 flex-1 overflow-hidden">
          <div className="hidden w-64 flex-none flex-col border-r border-sidebar-border bg-surface-sidebar md:flex">
            <div className="p-4 pb-2">
              <SettingsSearch
                activeTab={activeTab}
                inputRef={desktopSearchRef}
                onSelect={navigateToSetting}
                showShortcutHint
              />
            </div>
            <SettingsSidebar
              sections={navSections}
              activeTab={activeNavKey}
              onTabChange={handleTabChange}
              className="w-full min-h-0 flex-1 p-4 pt-2"
            />
          </div>
          <div className="flex flex-col flex-1 overflow-hidden">
            <div className="px-4 pt-4 sm:px-6 md:hidden">
              <SettingsSearch
                activeTab={activeTab}
                inputRef={mobileSearchRef}
                onSelect={navigateToSetting}
                showShortcutHint
              />
            </div>
            <SettingsMobileNav
              items={allNavItems}
              activeTab={activeNavKey}
              onTabChange={handleTabChange}
              className="flex-none px-4 pt-4 sm:px-6"
            />
            <main
              ref={mainRef}
              className="relative min-w-0 flex-1 overflow-y-auto">
              <PageBody className="space-y-6">
                <SettingsDisclosureControl
                  level={settingsLevel}
                  tab={activeTab}
                  onLevelChange={updateSettingsLevel}
                />
                <Suspense
                  fallback={
                    <div className="h-24 animate-pulse rounded-panel bg-surface-sunken" />
                  }>
                  <div
                    key={activeTab}
                    id="settings-tabpanel"
                    role="tabpanel"
                    aria-labelledby={`settings-tab-${activeNavKey}`}>
                    {tabContent[activeTab]}
                  </div>
                </Suspense>
              </PageBody>
            </main>
          </div>
        </PageContainer>
        <ConfirmActionDialog
          open={heldNavigation !== null}
          onOpenChange={(open) => {
            if (!open) setHeldNavigation(null)
          }}
          title={t("settings.unsaved_guard.title")}
          description={t("settings.unsaved_guard.description")}
          confirmLabel={t("settings.unsaved_guard.discard")}
          cancelLabel={t("settings.unsaved_guard.stay")}
          destructive
          onConfirm={() => {
            useUnsavedChangesStore.getState().clear()
            heldNavigation?.()
            setHeldNavigation(null)
          }}
        />
      </AppShell>
    </SettingsDisclosureProvider>
  )
}
