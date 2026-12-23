import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useMemo,
  useRef
} from "react"

export const ChatModelMenuContext = createContext<{
  triggerRef: RefObject<HTMLButtonElement | null>
  openModelMenu: () => void
} | null>(null)

/** Shares the composer's model picker with recovery actions in the same chat. */
export const ChatModelMenuProvider = ({
  children
}: {
  children: ReactNode
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const openModelMenu = useCallback(() => {
    const trigger = triggerRef.current
    // Base UI returns focus to the active trigger when the picker closes.
    trigger?.focus()
    trigger?.click()
  }, [])
  const menu = useMemo(() => ({ triggerRef, openModelMenu }), [openModelMenu])

  return <ChatModelMenuContext value={menu}>{children}</ChatModelMenuContext>
}
