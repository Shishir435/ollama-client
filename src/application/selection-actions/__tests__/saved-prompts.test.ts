import { describe, expect, it } from "vitest"
import { DEFAULT_PROMPT_TEMPLATES } from "@/lib/constants"
import { worksOnSelection } from "../saved-prompts"

describe("worksOnSelection", () => {
  it.each([
    ["Tweet this: {{selection}}", true],
    ["On {{ date }} about {{selection}}", true],
    ["Summarize the following content.", false],
    ["Compare {{selection}} with {{tabs}}", false],
    ["Reply to {{name}} about {{selection}}", false]
  ])("%s → %s", (userPrompt, works) => {
    expect(worksOnSelection({ userPrompt })).toBe(works)
  })

  /** The built-in prompts would only repeat the toolbar's own actions. */
  it("offers none of the prompts that come with the extension", () => {
    expect(DEFAULT_PROMPT_TEMPLATES.filter(worksOnSelection)).toEqual([])
  })
})
