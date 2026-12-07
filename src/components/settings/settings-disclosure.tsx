import { ChevronDown, ChevronUp } from "lucide-react"
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore
} from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import {
  getSettingsEntry,
  getSettingsEntryLevel,
  type SettingsLevel
} from "@/features/settings/settings-registry"

/**
 * Whether every gated control renders. Outside the options page, gates
 * show their controls and manually collapsible sections keep their defaults.
 */
const RevealAllContext = createContext<boolean | null>(null)

export const useSettingsRevealAll = () => useContext(RevealAllContext) === true

/** Counts the gated controls inside one scope, so the scope can offer them. */
interface GateCounter {
  add: () => () => void
  subscribe: (listener: () => void) => () => void
  get: () => number
}

const createGateCounter = (): GateCounter => {
  let count = 0
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) listener()
  }
  return {
    add: () => {
      count += 1
      notify()
      return () => {
        count -= 1
        notify()
      }
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get: () => count
  }
}

interface DisclosureScopeValue {
  counter: GateCounter
  revealed: boolean
}

const DisclosureScopeContext = createContext<DisclosureScopeValue | null>(null)

/**
 * Set by the options page: everything shows when the user asked for it in
 * General, or when a link points at a control that would otherwise be folded.
 */
export const SettingsDisclosureProvider = ({
  revealAll,
  children
}: {
  revealAll: boolean
  children: ReactNode
}) => (
  <RevealAllContext.Provider value={revealAll}>
    {children}
  </RevealAllContext.Provider>
)

/**
 * A card's less-used rows wait behind a "More options" link at the card's
 * foot, so the link sits where the rows will appear.
 */
export const SettingsDisclosureScope = ({
  children
}: {
  children: ReactNode
}) => {
  const { t } = useTranslation()
  const revealAll = useContext(RevealAllContext) ?? true
  const [counter] = useState(createGateCounter)
  const count = useSyncExternalStore(
    counter.subscribe,
    counter.get,
    counter.get
  )
  const [revealed, setRevealed] = useState(false)
  const scope = useMemo(() => ({ counter, revealed }), [counter, revealed])
  const Icon = revealed ? ChevronUp : ChevronDown

  return (
    <DisclosureScopeContext.Provider value={scope}>
      {children}
      {!revealAll && count > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={revealed}
          className="text-muted-foreground"
          onClick={() => setRevealed((current) => !current)}>
          <Icon className="icon-sm" aria-hidden />
          {t(
            revealed
              ? "settings.disclosure.fewer_options"
              : "settings.disclosure.more_options"
          )}
        </Button>
      )}
    </DisclosureScopeContext.Provider>
  )
}

/**
 * Handed to a card that a page folds: the card draws its own header as the
 * control that opens it, so a folded card still says what it holds.
 */
export interface SettingsCardFold {
  folded: boolean
  toggle: () => void
}

export const SettingsCardFoldContext = createContext<SettingsCardFold | null>(
  null
)

/**
 * Renders a control unless it is one most people never touch. Inside a card
 * it waits for that card's "More options"; around a whole card it folds the
 * card to its header, in place. Whatever an opened gate holds shows in full:
 * a card the user asked to see does not fold again inside.
 */
export const SettingsLevelGate = ({
  settingId,
  level,
  children
}: {
  settingId?: string
  level?: SettingsLevel
  children: ReactNode
}) => {
  const revealAll = useContext(RevealAllContext)
  const scope = useContext(DisclosureScopeContext)
  const [open, setOpen] = useState(false)
  const required =
    level ?? getSettingsEntryLevel(getSettingsEntry(settingId ?? ""))
  const gated = required !== "basic"
  const counter = scope?.counter
  const fold = useMemo(
    () => ({ folded: !open, toggle: () => setOpen((current) => !current) }),
    [open]
  )

  useEffect(() => {
    if (!gated || !counter) return
    return counter.add()
  }, [gated, counter])

  if (!gated || revealAll === null) return children
  if (revealAll || scope) {
    return revealAll || scope?.revealed ? (
      <RevealAllContext.Provider value={true}>
        {children}
      </RevealAllContext.Provider>
    ) : null
  }
  /** One tree for both states, so opening a card does not remount it. */
  return (
    <SettingsCardFoldContext.Provider value={fold}>
      <RevealAllContext.Provider value={open}>
        {children}
      </RevealAllContext.Provider>
    </SettingsCardFoldContext.Provider>
  )
}
