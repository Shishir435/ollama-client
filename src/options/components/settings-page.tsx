import {
  Activity,
  Bot,
  BookOpen,
  FolderOpen,
  Github,
  History,
  Globe,
  Lock,
  MessageSquare,
  MousePointerClick,
  PanelTop,
  Plug,
  SlidersHorizontal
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
import { TooltipActionButton } from "@/components/actions"
import {
  AppShell,
  PageBody,
  PageContainer,
  PageHeader
} from "@/components/layout"
import { ConfirmActionDialog } from "@/components/settings/confirm-action-dialog"
import { SettingsDisclosureProvider } from "@/components/settings/settings-disclosure"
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
  SETTINGS_TAB_LABEL_KEYS,
  type SettingsTab
} from "@/features/settings/settings-registry"
import type { SettingsSearchRecord } from "@/features/settings/settings-search-index"
import {
  useHasUnsavedSettings,
  useUnsavedChangesStore
} from "@/features/settings/stores/unsaved-changes-store"
import { useSetting } from "@/hooks/use-setting"
import { HIGHLIGHT_FOCUS_DELAY_MS } from "@/lib/constants"
import { SOCIAL_LINKS } from "@/lib/constants-ui"
import { isMacPlatform } from "@/lib/platform"
import { SETTINGS } from "@/lib/storage/settings"
import GeneralSettingsTab from "@/options/components/tabs/general-settings-tab"
import { useSettingsRoute } from "./use-settings-route"

const SettingsStatusPanel = lazy(() => import("./status/settings-status-panel"))
const StatusAttentionProbe = lazy(
  () => import("./status/status-attention-probe")
)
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
const WebSettingsTab = lazy(
  () => import("@/options/components/tabs/web-settings-tab")
)
const ToolsSettingsTab = lazy(
  () => import("@/options/components/tabs/tools-settings-tab")
)
const AllSettingsTab = lazy(
  () => import("@/options/components/tabs/all-settings-tab")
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
  const searchRef = useRef<HTMLInputElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const [settingsLevel] = useSetting(SETTINGS.SETTINGS_LEVEL)
  const hasUnsaved = useHasUnsavedSettings()
  const {
    route,
    providerEpoch,
    navigateTo,
    heldNavigation,
    setHeldNavigation
  } = useSettingsRoute(Boolean(AgentSettingsTab))
  const activeTab = route.tab === "home" ? undefined : route.tab
  const activeFocusId = route.focusId ?? null
  /**
   * Folded controls unfold everywhere when the user asked for that in General,
   * or when a link points at one: a search hit must land on something visible.
   */
  const revealAll =
    settingsLevel !== "basic" ||
    Boolean(activeFocusId && getSettingsEntry(activeFocusId)?.advanced)
  const [attentionCount, setAttentionCount] = useState(0)
  const navLabel = (tab: SettingsTab) => t(SETTINGS_TAB_LABEL_KEYS[tab])

  const navSections: NavSection[] = [
    {
      title: t("settings.sections.overview"),
      items: [
        {
          key: "home",
          label: t("settings.status.nav"),
          icon: Activity,
          attention:
            attentionCount > 0
              ? t("settings.status.summary.attention", {
                  count: attentionCount
                })
              : undefined
        },
        { key: "models", label: navLabel("models"), icon: Bot },
        { key: "general", label: navLabel("general"), icon: MessageSquare }
      ]
    },
    {
      title: t("settings.sections.uses"),
      items: [
        { key: "browser", label: navLabel("browser"), icon: PanelTop },
        { key: "knowledge", label: navLabel("knowledge"), icon: FolderOpen },
        { key: "web", label: navLabel("web"), icon: Globe }
      ]
    },
    {
      title: t("settings.sections.you"),
      items: [
        {
          key: "tools",
          label: navLabel("tools"),
          icon: Plug,
          badge: t("agent.experimental_badge")
        },
        ...(AgentSettingsTab
          ? [
              {
                key: "agent" as const,
                label: navLabel("agent"),
                icon: MousePointerClick,
                badge: t("agent.experimental_badge")
              }
            ]
          : []),
        { key: "privacy", label: navLabel("privacy"), icon: Lock }
      ]
    },
    {
      title: "",
      items: [
        { key: "all", label: navLabel("all"), icon: SlidersHorizontal },
        { key: "help", label: navLabel("help"), icon: BookOpen }
      ]
    }
  ]

  const tabContent: Record<SettingsTab | "home", ReactNode> = {
    home: (
      <SettingsStatusPanel
        navigateTo={navigateTo}
        agentAvailable={Boolean(AgentSettingsTab)}
      />
    ),
    general: <GeneralSettingsTab activeFocusId={activeFocusId} />,
    models: (
      <ModelsSettingsTab key={providerEpoch} activeFocusId={activeFocusId} />
    ),
    browser: <BrowserSettingsTab activeFocusId={activeFocusId} />,
    agent: AgentSettingsTab && <AgentSettingsTab />,
    knowledge: <KnowledgeSettingsTab activeFocusId={activeFocusId} />,
    web: <WebSettingsTab />,
    tools: <ToolsSettingsTab />,
    privacy: <PrivacySettingsTab navigateTo={navigateTo} />,
    all: <AllSettingsTab navigateTo={navigateTo} />,
    help: <HelpSettingsTab />
  }

  const allNavItems = navSections.flatMap((s) => s.items)
  const navigateToSetting = useCallback(
    (record: SettingsSearchRecord) => navigateTo(record.tab, record.focusId),
    [navigateTo]
  )

  useEffect(() => {
    if (!activeFocusId) return

    const ringClasses = [
      "ring-2",
      "ring-primary",
      "ring-offset-2",
      "ring-offset-background"
    ]
    const main = mainRef.current
    if (!main) return

    let timer: number | undefined
    let highlighted: Element | undefined
    const selectorId = CSS.escape(activeFocusId)
    const highlightWhenReady = () => {
      const focusTarget =
        main.querySelector(`#${selectorId}:not([aria-hidden="true"])`) ??
        main.querySelector(`[data-settings-focus-id="${selectorId}"]`)
      // A loading section above the target can still push it off screen.
      if (!focusTarget || main.querySelector('[aria-busy="true"]')) return
      observer.disconnect()

      highlighted =
        focusTarget.closest("[data-settings-focus='true']") || focusTarget
      highlighted.scrollIntoView({
        block: "center",
        behavior: "instant"
      })
      highlighted.classList.add(...ringClasses)
      timer = window.setTimeout(() => {
        highlighted?.classList.remove(...ringClasses)
      }, HIGHLIGHT_FOCUS_DELAY_MS)
      if (focusTarget instanceof HTMLElement) {
        const control = focusTarget.matches(
          "input,button,select,textarea,a,[tabindex]"
        )
          ? focusTarget
          : focusTarget.querySelector<HTMLElement>(
              '[role="switch"][tabindex="0"],input:not([disabled],[aria-hidden="true"]),button:not([disabled]),select,textarea,a[href]'
            )
        control?.focus({ preventScroll: true })
      }
    }
    const observer = new MutationObserver(highlightWhenReady)
    observer.observe(main, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["id", "data-settings-focus-id", "aria-busy"]
    })
    highlightWhenReady()
    return () => {
      observer.disconnect()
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
    if (route.focusId) return
    mainRef.current?.scrollTo?.({ top: 0 })
    if (!(document.activeElement instanceof HTMLSelectElement)) {
      headingRef.current?.focus({ preventScroll: true })
    }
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
      const search = searchRef.current
      if (
        !search ||
        (isEditableTarget(event.target) && event.target !== search)
      )
        return
      event.preventDefault()
      search.focus()
      search.select()
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [])

  return (
    <SettingsDisclosureProvider revealAll={revealAll}>
      <AppShell className="options-page bg-background">
        <PageHeader className="z-50 bg-background">
          <PageContainer className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6 md:flex-nowrap">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 text-base font-semibold tracking-tight">
              <img src="/assets/icon-64.png" className="size-8" alt="" />
              <span className="wrap-anywhere text-sm sm:text-base">
                {t("settings.page.title")}
              </span>
            </div>
            <SettingsSearch
              activeTab={activeTab}
              inputRef={searchRef}
              onSelect={navigateToSetting}
              showShortcutHint
              className="order-last w-full md:order-none md:w-72"
            />
            <div className="flex shrink-0 items-center gap-1">
              <TooltipActionButton
                label={t("settings.history.title")}
                variant="ghost"
                size="icon"
                onClick={() => navigateTo("home", "recent-changes")}
                icon={<History className="icon-md" />}
              />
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
          <div className="hidden w-56 flex-none flex-col border-r md:flex lg:w-60">
            <SettingsSidebar
              sections={navSections}
              activeTab={route.tab}
              onTabChange={navigateTo}
              className="w-full min-h-0 flex-1 px-3 py-5"
            />
          </div>
          <div className="flex min-w-0 flex-col flex-1 overflow-hidden">
            <SettingsMobileNav
              items={allNavItems}
              activeTab={route.tab}
              onTabChange={navigateTo}
            />
            <main
              aria-labelledby="settings-heading"
              ref={mainRef}
              className="relative min-w-0 flex-1 overflow-y-auto">
              <PageBody className="max-w-4xl space-y-6 lg:px-12">
                <h1
                  id="settings-heading"
                  ref={headingRef}
                  tabIndex={-1}
                  className="max-md:sr-only text-2xl font-semibold tracking-tight outline-none">
                  {activeTab ? navLabel(activeTab) : t("settings.status.title")}
                </h1>
                <Suspense
                  fallback={
                    <div className="h-24 animate-pulse rounded-panel bg-surface-sunken" />
                  }>
                  <div key={route.tab}>{tabContent[route.tab]}</div>
                </Suspense>
              </PageBody>
            </main>
          </div>
        </PageContainer>
        <Suspense fallback={null}>
          <StatusAttentionProbe
            agentAvailable={Boolean(AgentSettingsTab)}
            onAttention={setAttentionCount}
          />
        </Suspense>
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
