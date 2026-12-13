import { describe, expect, it } from "vitest"
import {
  appearanceChoices,
  appearanceSetting,
  applyAppearance,
  defaultAppearance
} from "../appearance"
import { getSettingDescriptor } from "../setting-registry"

describe("appearance preferences", () => {
  it("validates every choice with the same descriptor used by backups", () => {
    expect(getSettingDescriptor(appearanceSetting.key)).toBe(appearanceSetting)
    expect(appearanceSetting.scope).toBe("sync-safe")
    for (const [field, choices] of Object.entries(appearanceChoices)) {
      for (const choice of choices) {
        const data = { ...defaultAppearance, [field]: choice }
        expect(appearanceSetting.parser?.safeParse(data)).toEqual({
          success: true,
          data
        })
      }
      expect(
        appearanceSetting.parser?.safeParse({
          ...defaultAppearance,
          [field]: "unknown"
        }).success
      ).toBe(false)
    }
  })

  it.each([11, 23, 15.5, "16", null, NaN])(
    "rejects invalid font sizes (%s)",
    (fontSize) => {
      expect(
        appearanceSetting.parser?.safeParse({ ...defaultAppearance, fontSize })
          .success
      ).toBe(false)
    }
  )

  it("isolates the selection overlay from host styles and follows resets", () => {
    const page = document.createElement("div")
    const overlay = document.createElement("div")
    overlay.id = "selection-actions-root"
    page.attachShadow({ mode: "open" }).append(overlay)
    const custom = {
      ...defaultAppearance,
      palette: "forest",
      fontSize: 22,
      arbitrary: "ignored"
    } as const
    applyAppearance(overlay, custom)
    expect(overlay.dataset.palette).toBe("forest")
    expect(overlay.dataset.arbitrary).toBeUndefined()
    expect(overlay.style.getPropertyValue("--chat-font-size")).toBe("22px")
    expect(page.dataset.palette).toBeUndefined()
    applyAppearance(overlay, defaultAppearance)
    expect(overlay.dataset.palette).toBe("zinc")
    expect(overlay.style.getPropertyValue("--chat-font-size")).toBe("15px")
  })
})
