import type { TFunction } from "i18next"
import { describe, expect, it } from "vitest"
import { DEFAULT_PROMPT_TEMPLATES } from "@/lib/constants"
import type { PromptTemplate } from "@/types/ui-state"
import {
  localizeBuiltInTemplate,
  withoutUntouchedTranslations
} from "../localize-built-in-templates"

const t = ((key: string) => `~${key}`) as unknown as TFunction
const shipped = DEFAULT_PROMPT_TEMPLATES[0] as PromptTemplate

describe("localizeBuiltInTemplate", () => {
  it("shows an unedited built-in through the translator", () => {
    expect(localizeBuiltInTemplate(shipped, t)).toMatchObject({
      title: "~prompts.built_in.summarize.title",
      userPrompt: "~prompts.built_in.summarize.userPrompt",
      tags: shipped.tags
    })
  })

  it("keeps an edited field verbatim and still translates the rest", () => {
    const result = localizeBuiltInTemplate(
      { ...shipped, userPrompt: "My own wording" },
      t
    )
    expect(result.userPrompt).toBe("My own wording")
    expect(result.title).toBe("~prompts.built_in.summarize.title")
  })

  it("leaves a user template alone, even one that copies built-in text", () => {
    const own = { ...shipped, id: "7f1c" }
    expect(localizeBuiltInTemplate(own, t)).toBe(own)
  })

  it("resolves dashed ids to underscore keys", () => {
    const outline = DEFAULT_PROMPT_TEMPLATES.find(
      (item) => item.id === "research-outline"
    ) as PromptTemplate
    expect(localizeBuiltInTemplate(outline, t).title).toBe(
      "~prompts.built_in.research_outline.title"
    )
  })

  it("ships the research outline prompt uncorrupted", () => {
    const outline = DEFAULT_PROMPT_TEMPLATES.find(
      (item) => item.id === "research-outline"
    )
    expect(outline?.userPrompt).not.toContain("outline-solid")
    expect(outline?.tags).not.toContain("outline-solid")
  })
})

describe("withoutUntouchedTranslations", () => {
  it("stores only what the user changed on a translated built-in", () => {
    const shown = localizeBuiltInTemplate(shipped, t)
    expect(
      withoutUntouchedTranslations(
        { ...shown, title: "Mein Titel" },
        shipped,
        t
      )
    ).toEqual(
      expect.not.objectContaining({
        description: expect.anything(),
        category: expect.anything(),
        userPrompt: expect.anything()
      })
    )
    expect(
      withoutUntouchedTranslations(
        { ...shown, title: "Mein Titel" },
        shipped,
        t
      ).title
    ).toBe("Mein Titel")
  })

  it("passes a user template's edit through whole", () => {
    const own = { ...shipped, id: "7f1c" }
    const edit = { title: "x", userPrompt: own.userPrompt }
    expect(withoutUntouchedTranslations(edit, own, t)).toEqual(edit)
  })
})
