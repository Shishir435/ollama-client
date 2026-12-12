import { useCallback, useEffect, useRef, useState } from "react"
import { PROVIDER_SELECTED_EVENT } from "@/features/model/hooks/use-provider-settings-state"
import {
  getSettingsEntry,
  resolveSettingsTab,
  type SettingsTab
} from "@/features/settings/settings-registry"
import { hasUnsavedSettings } from "@/features/settings/stores/unsaved-changes-store"
import { PRIVACY_SECTION_IDS } from "./tabs/privacy-section-ids"

interface SettingsRoute {
  tab: SettingsTab | "home"
  focusId?: string
  providerId?: string
}

const readRoute = (agentAvailable: boolean): SettingsRoute => {
  const params = new URLSearchParams(window.location.search)
  const requestedFocus = params.get("focus")?.replace(/^"+|"+$/g, "")
  const requestedTab = params.get("tab")?.replace(/^"+|"+$/g, "")
  const focus =
    requestedFocus === "provider-settings"
      ? "provider-picker"
      : requestedFocus || undefined
  const entry = focus ? getSettingsEntry(focus) : undefined
  const focusId = entry?.focusId ?? focus
  const focusTab =
    focusId === PRIVACY_SECTION_IDS.backup ? "privacy" : entry?.tab
  const linkedTab = focusTab || resolveSettingsTab(requestedTab)
  const providerId = params.get("provider") || undefined
  const fallbackTab = providerId
    ? "models"
    : focusId && focusId !== "recent-changes"
      ? "general"
      : "home"
  const tab =
    linkedTab === "agent" && !agentAvailable
      ? "general"
      : (linkedTab ?? fallbackTab)
  return { tab, focusId, providerId: tab === "models" ? providerId : undefined }
}

const routeUrl = ({ tab, focusId, providerId }: SettingsRoute): URL => {
  const url = new URL(window.location.href)
  url.searchParams.delete("tab")
  url.searchParams.delete("focus")
  url.searchParams.delete("provider")
  if (tab !== "home") url.searchParams.set("tab", tab)
  if (focusId) url.searchParams.set("focus", focusId)
  if (providerId) url.searchParams.set("provider", providerId)
  return url
}

const historyIndex = (): number | undefined => {
  const index: unknown = window.history.state?.ollamaSettingsIndex
  return typeof index === "number" ? index : undefined
}

const leavesDraftOwner = (current: SettingsRoute, next: SettingsRoute) =>
  current.tab !== next.tab || current.providerId !== next.providerId

/** The Options URL owns navigation, including entry points and Back/Forward. */
export const useSettingsRoute = (agentAvailable: boolean) => {
  const [route, setRoute] = useState(() => readRoute(agentAvailable))
  const current = useRef({ route, index: historyIndex() ?? 0 })
  const [heldNavigation, setHeldNavigation] = useState<(() => void) | null>(
    null
  )
  const restore = useRef<{ index: number; resume: () => void } | null>(null)
  /**
   * Remounts the Models tab only when a route names a provider other than the
   * one on screen; picking a provider in the tab updates the URL in place.
   */
  const [providerEpoch, setProviderEpoch] = useState(0)

  const show = useCallback((next: SettingsRoute, index: number) => {
    if (next.providerId !== current.current.route.providerId)
      setProviderEpoch((epoch) => epoch + 1)
    current.current = { route: next, index }
    setRoute(next)
  }, [])

  const navigate = useCallback(
    (next: SettingsRoute) => {
      const commit = () => {
        const url = routeUrl(next)
        const index = current.current.index
        if (url.href !== window.location.href) {
          window.history.pushState({ ollamaSettingsIndex: index + 1 }, "", url)
          show(next, index + 1)
        } else {
          show(next, index)
        }
      }
      if (
        leavesDraftOwner(current.current.route, next) &&
        hasUnsavedSettings()
      ) {
        setHeldNavigation(() => commit)
      } else {
        commit()
      }
    },
    [show]
  )

  useEffect(() => {
    /**
     * A provider picked on Models becomes its own history entry, so reload
     * reopens it and Back steps through earlier picks. The tab already shows
     * it, so this records the route without remounting the tab; the picker
     * itself asks before leaving an unsaved draft.
     */
    const onProviderSelected = (event: Event) => {
      const providerId = (event as CustomEvent<string>).detail
      const { route: shown, index } = current.current
      if (shown.tab !== "models" || shown.providerId === providerId) return
      const next = { ...shown, providerId, focusId: undefined }
      current.current = { route: next, index: index + 1 }
      window.history.pushState(
        { ollamaSettingsIndex: index + 1 },
        "",
        routeUrl(next)
      )
      setRoute(next)
    }
    window.addEventListener(PROVIDER_SELECTED_EVENT, onProviderSelected)
    return () =>
      window.removeEventListener(PROVIDER_SELECTED_EVENT, onProviderSelected)
  }, [])

  useEffect(() => {
    const { route: initialRoute, index } = current.current
    window.history.replaceState(
      { ...window.history.state, ollamaSettingsIndex: index },
      "",
      routeUrl(initialRoute)
    )
    const onPopState = () => {
      const next = readRoute(agentAvailable)
      const nextIndex = historyIndex()
      const previous = current.current

      if (restore.current && nextIndex === restore.current.index) {
        const { resume } = restore.current
        restore.current = null
        setHeldNavigation(() => resume)
        return
      }

      if (leavesDraftOwner(previous.route, next) && hasUnsavedSettings()) {
        if (nextIndex !== undefined && nextIndex !== previous.index) {
          // Put the browser cursor back while the draft stays mounted.
          restore.current = {
            index: previous.index,
            resume: () => window.history.go(nextIndex - previous.index)
          }
          window.history.go(previous.index - nextIndex)
        } else {
          // An untracked same-document entry can come from a fragment change.
          window.history.replaceState(
            { ollamaSettingsIndex: previous.index },
            "",
            routeUrl(previous.route)
          )
          setHeldNavigation(() => () => navigate(next))
        }
        return
      }

      setHeldNavigation(null)
      show(next, nextIndex ?? previous.index)
    }

    window.addEventListener("popstate", onPopState)
    return () => window.removeEventListener("popstate", onPopState)
  }, [agentAvailable, navigate, show])

  const navigateTo = useCallback(
    (tab: SettingsRoute["tab"], focusId?: string) => {
      const previous = current.current.route
      const providerId = tab === previous.tab ? previous.providerId : undefined
      navigate({ tab, focusId, providerId })
    },
    [navigate]
  )
  return {
    route,
    providerEpoch,
    navigateTo,
    heldNavigation,
    setHeldNavigation
  }
}
