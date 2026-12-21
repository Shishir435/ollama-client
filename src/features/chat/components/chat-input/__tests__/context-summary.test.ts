import { describe, expect, it } from "vitest"
import { buildContextSummary, countContextSources } from "../context-summary"

const t = (key: string, options?: Record<string, unknown>) =>
  options?.count === undefined ? key : `${key}:${options.count}`

const none = {
  pageStaged: false,
  selectionCount: 0,
  tabAccess: false,
  selectedTabCount: 0,
  fileCount: 0,
  imageCount: 0
}

describe("context summary", () => {
  it("says nothing is attached, and counts zero, with every switch at its default", () => {
    expect(buildContextSummary(none, t)).toBe("chat.context.none")
    expect(countContextSources(none)).toBe(0)
  })

  it("does not count tab access itself as context, only the tabs selected", () => {
    const pageOnly = { ...none, tabAccess: true }
    expect(buildContextSummary(pageOnly, t)).toBe("chat.context.none")
    expect(countContextSources(pageOnly)).toBe(0)
    expect(buildContextSummary({ ...pageOnly, selectedTabCount: 3 }, t)).toBe(
      "chat.context.tabs:3"
    )
    expect(countContextSources({ ...pageOnly, selectedTabCount: 3 })).toBe(3)
  })

  it("ignores a tab selection while tab access is off", () => {
    expect(countContextSources({ ...none, selectedTabCount: 2 })).toBe(0)
  })

  it("counts a staged page whatever tab access says", () => {
    const staged = { ...none, pageStaged: true }
    expect(buildContextSummary(staged, t)).toBe("chat.context.tabs:1")
    expect(
      countContextSources({ ...staged, tabAccess: true, selectedTabCount: 1 })
    ).toBe(2)
  })

  it("counts each file and image as an item and names them in prompt order", () => {
    const attached = {
      pageStaged: false,
      selectionCount: 3,
      tabAccess: true,
      selectedTabCount: 2,
      fileCount: 1,
      imageCount: 4
    }
    expect(countContextSources(attached)).toBe(10)
    expect(buildContextSummary(attached, t)).toBe(
      "chat.context.tabs:2 · chat.context.selections:3 · chat.context.files:1 · chat.context.images:4"
    )
  })
})
