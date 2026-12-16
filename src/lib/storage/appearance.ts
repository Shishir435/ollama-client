import { STORAGE_KEYS } from "@/lib/constants"
import { defineSetting } from "./setting-descriptor"

export const appearanceChoices = {
  palette: ["zinc", "slate", "stone", "ocean", "forest", "violet"],
  accent: ["auto", "blue", "teal", "purple", "rose", "amber"],
  density: ["compact", "comfortable"],
  layout: ["minimal", "bubble"],
  corners: ["sharp", "subtle", "rounded"],
  syntax: ["adaptive", "paper", "midnight"]
} as const
export const MIN_CHAT_FONT = 12
export const MAX_CHAT_FONT = 22

export type Appearance = {
  [K in keyof typeof appearanceChoices]: (typeof appearanceChoices)[K][number]
} & { fontSize: number }

export const defaultAppearance: Appearance = {
  palette: "zinc",
  accent: "auto",
  density: "comfortable",
  layout: "bubble",
  corners: "subtle",
  syntax: "adaptive",
  fontSize: 15
}

/**
 * This descriptor also runs in the selection overlay. Keep it independent of
 * the extension page settings bundle and only pass known fields to the DOM.
 */
export const appearanceSetting = defineSetting<Appearance>(
  STORAGE_KEYS.THEME.APPEARANCE,
  {
    defaultValue: defaultAppearance,
    parser: {
      /**
       * Field-by-field merge: a value written by a newer or older build keeps
       * every field it still gets right and defaults the rest, so a sync-safe
       * read never resets the whole object.
       */
      safeParse(value) {
        if (!value || typeof value !== "object" || Array.isArray(value))
          return { success: false }
        const input = value as Record<string, unknown>
        const data: Record<string, unknown> = { ...defaultAppearance }
        for (const [key, choices] of Object.entries(appearanceChoices)) {
          if (choices.some((choice) => choice === input[key]))
            data[key] = input[key]
        }
        const size = input.fontSize
        if (
          typeof size === "number" &&
          Number.isInteger(size) &&
          size >= MIN_CHAT_FONT &&
          size <= MAX_CHAT_FONT
        )
          data.fontSize = size
        return { success: true, data: data as Appearance }
      }
    }
  }
)

export function applyAppearance(root: HTMLElement, value: Appearance) {
  for (const key of Object.keys(
    appearanceChoices
  ) as (keyof typeof appearanceChoices)[]) {
    root.dataset[key] = value[key]
  }
  root.style.setProperty(
    "--chat-font-size",
    root.id === "selection-actions-root"
      ? `${value.fontSize}px`
      : `${value.fontSize / 16}rem`
  )
}
