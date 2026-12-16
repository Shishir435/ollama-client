import { readFileSync } from "node:fs"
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
          palette: "ocean",
          [field]: "unknown"
        })
      ).toEqual({
        success: true,
        data: {
          ...defaultAppearance,
          palette: field === "palette" ? defaultAppearance.palette : "ocean"
        }
      })
    }
  })

  it("keeps valid fields when others are missing, unknown or extra", () => {
    expect(
      appearanceSetting.parser?.safeParse({
        palette: "forest",
        future: "x",
        fontSize: 99
      })
    ).toEqual({
      success: true,
      data: { ...defaultAppearance, palette: "forest" }
    })
    expect(appearanceSetting.parser?.safeParse({})).toEqual({
      success: true,
      data: defaultAppearance
    })
    expect(appearanceSetting.parser?.safeParse("zinc").success).toBe(false)
    expect(appearanceSetting.parser?.safeParse(null).success).toBe(false)
    expect(appearanceSetting.parser?.safeParse([]).success).toBe(false)
  })

  it.each([11, 23, 15.5, "16", null, NaN])(
    "defaults invalid font sizes (%s)",
    (fontSize) => {
      expect(
        appearanceSetting.parser?.safeParse({
          ...defaultAppearance,
          palette: "ocean",
          fontSize
        })
      ).toEqual({
        success: true,
        data: { ...defaultAppearance, palette: "ocean" }
      })
    }
  )

  it("keeps the pre-paint script's choice lists equal to appearanceChoices", () => {
    const source = readFileSync("public/assets/theme-init.js", "utf8")
    const block = source.match(/var CHOICES = (\{[\s\S]*?\n {2}\})/)?.[1]
    expect(block).toBeDefined()
    expect(new Function(`return ${block}`)()).toEqual(appearanceChoices)
  })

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
