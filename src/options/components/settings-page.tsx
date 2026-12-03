import {
  BookOpen,
  Bot,
  Brain,
  FileText,
  Github,
  HardDrive,
  House,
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
  type SettingsLevel
} from "@/features/settings/settings-registry"
import type { SettingsSearchRecord } from "@/features/settings/settings-search-index"
import {
  useHasUnsavedSettings,
  useUnsavedChangesStore
} from "@/features/settings/stores/unsaved-changes-store"
import { HIGHLIGHT_FOCUS_DELAY_MS } from "@/lib/constants"
import { SOCIAL_LINKS } from "@/lib/constants-ui"
import { isMacPlatform } from "@/lib/platform"
import { motionSafeScrollBehavior } from "@/lib/reduced-motion"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import GeneralSettingsTab from "@/options/components/tabs/general-settings-tab"
import { PRIVACY_SECTION_IDS } from "@/options/components/tabs/privacy-section-ids"
import { useSettingsRoute } from "./use-settings-route"

const SettingsHomePanel = lazy(() => import("./settings-home-panel"))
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

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLInputElement)

export const SettingsPage = () => {
  const { t } = useTranslation()
  const desktopSearchRef = useRef<HTMLInputElement>(null)
  const mobileSearchRef = useRef<HTMLInputElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const userSelectedLevelRef = useRef(false)
  const [settingsLevel, setSettingsLevel] = useState<SettingsLevel>("basic")
  const hasUnsaved = useHasUnsavedSettings()
  const {
    route,
    providerEpoch,
    navigateTo,
    heldNavigation,
    setHeldNavigation
  } = useSettingsRoute(Boolean(AgentSettingsTab))
  const [dismissedReveal, setDismissedReveal] = useState<typeof route | null>(
    null
  )
  const activeTab = route.tab === "home" ? undefined : route.tab
  const activeFocusId =
    dismissedReveal === route ? null : (route.focusId ?? null)
  const requiredLevel = getSettingsEntryLevel(
    activeFocusId ? getSettingsEntry(activeFocusId) : undefined
  )
  const displayLevel = maxSettingsLevel(settingsLevel, requiredLevel)
  const activeNavKey =
    route.focusId === PRIVACY_SECTION_IDS.backup ? "privacy-backup" : route.tab

  useEffect(() => {
    let active = true
    readSetting(SETTINGS.SETTINGS_LEVEL)
      .then((stored) => {
        if (
          active &&
          !userSelectedLevelRef.current &&
          isSettingsLevel(stored)
        ) {
          setSettingsLevel(stored)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const updateSettingsLevel = (next: SettingsLevel) => {
    userSelectedLevelRef.current = true
    setDismissedReveal(route)
    setSettingsLevel(next)
    void writeSetting(SETTINGS.SETTINGS_LEVEL, next)
  }

  const navSections: NavSection[] = [
    {
      title: t("settings.sections.setup"),
      items: [
        { key: "home", label: t("settings.home.nav"), icon: House },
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
    home: <SettingsHomePanel navigateTo={navigateTo} />,
    general: <GeneralSettingsTab activeFocusId={activeFocusId} />,
    models: (
      <ModelsSettingsTab key={providerEpoch} activeFocusId={activeFocusId} />
    ),
    browser: <BrowserSettingsTab activeFocusId={activeFocusId} />,
    ...(AgentSettingsTab ? { agent: <AgentSettingsTab /> } : {}),
    knowledge: <KnowledgeSettingsTab activeFocusId={activeFocusId} />,
    privacy: <PrivacySettingsTab />,
    help: <HelpSettingsTab />
  }

  const allNavItems = navSections.flatMap((s) => s.items)
  const navigateToSetting = useCallback(
    (record: SettingsSearchRecord) => navigateTo(record.tab, record.focusId),
    [navigateTo]
  )

  const handleTabChange = (key: string) => {
    const target = allNavItems.find((item) => item.key === key)?.target
    if (target && isSettingsTab(target.tab)) {
      navigateTo(target.tab, target.anchorId)
    } else if (key === "home" || isSettingsTab(key)) {
      navigateTo(key)
    }
  }

  useEffect(() => {
    if (!activeFocusId) return

    const ringClasses = [
      "ring-2",
      "ring-primary",
      "ring-offset-2",
      "ring-offset-background"
    ]
    let timer: number
    let attempts = 0
    let highlighted: Element | undefined
    const highlightWhenReady = () => {
      const focusTarget =
        document.getElementById(activeFocusId) ||
        document.querySelector(
          `[data-settings-focus-id="${CSS.escape(activeFocusId)}"]`
        )
      if (!focusTarget) {
        if (++attempts < 40) timer = window.setTimeout(highlightWhenReady, 50)
        return
      }

      highlighted =
        focusTarget.closest("[data-settings-focus='true']") || focusTarget
      highlighted.scrollIntoView({
        block: "center",
        behavior: motionSafeScrollBehavior()
      })
      highlighted.classList.add(...ringClasses)
      timer = window.setTimeout(() => {
        highlighted?.classList.remove(...ringClasses)
      }, HIGHLIGHT_FOCUS_DELAY_MS)
      if (focusTarget instanceof HTMLElement) {
        focusTarget.focus({ preventScroll: true })
      }
    }
    timer = window.setTimeout(highlightWhenReady, 0)
    return () => {
      window.clearTimeout(timer)
      highlighted?.classList.remove(...ringClasses)
    }
  }, [activeFocusId, route])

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
    if (!route.focusId) mainRef.current?.scrollTo?.({ top: 0 })
  }, [route.tab, route.focusId])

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
    <SettingsDisclosureProvider level={displayLevel}>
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
                {activeTab && (
                  <SettingsDisclosureControl
                    level={settingsLevel}
                    shownLevel={displayLevel}
                    tab={activeTab}
                    onLevelChange={updateSettingsLevel}
                  />
                )}
                <Suspense
                  fallback={
                    <div className="h-24 animate-pulse rounded-panel bg-surface-sunken" />
                  }>
                  <div
                    key={route.tab}
                    id="settings-tabpanel"
                    role="tabpanel"
                    aria-labelledby={`settings-tab-${activeNavKey}`}>
                    {tabContent[route.tab]}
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
