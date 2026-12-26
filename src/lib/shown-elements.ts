/**
 * Whether an element's styles keep all of its text off the screen. One that is
 * only see-through is left to the caller: it may be about to fade in.
 */
export const isHidden = (
  element: Element,
  style: CSSStyleDeclaration
): boolean =>
  style.display === "none" ||
  style.contentVisibility === "hidden" ||
  /** Text kept for screen readers only: one clipped pixel. */
  (style.position === "absolute" &&
    style.overflow === "hidden" &&
    (element as HTMLElement).offsetWidth <= 1)

/** An invisible element can still hold visible ones. */
export const isInvisible = (style: CSSStyleDeclaration): boolean =>
  /^(hidden|collapse)$/.test(style.visibility)

type Shadowed = Element & { openOrClosedShadowRoot?: ShadowRoot | null }

export const shadowOf = (element: Element): ShadowRoot | null => {
  if (element.shadowRoot) return element.shadowRoot
  if (!element.localName.includes("-") && element.localName !== "div")
    return null
  const dom = globalThis.chrome?.dom
  return (
    dom?.openOrClosedShadowRoot?.(element as HTMLElement) ??
    (element as Shadowed).openOrClosedShadowRoot ??
    null
  )
}

/** What the page draws inside an element, shadow roots and slots included. */
export const shownChildren = (
  element: Element,
  root: ShadowRoot | null
): Node[] => {
  if (root) return [...root.childNodes]
  const slotted =
    element.nodeName === "SLOT"
      ? (element as HTMLSlotElement).assignedNodes()
      : []
  return slotted.length > 0 ? slotted : [...element.childNodes]
}
