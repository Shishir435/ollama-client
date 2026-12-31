import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import type { FindState } from "../../page-find"

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  notify: () => {},
  start: vi.fn(),
  stop: vi.fn(),
  setQuery: vi.fn(),
  step: vi.fn(),
  choose: vi.fn(),
  openSettings: vi.fn(async () => undefined)
}))
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${Object.values(values).join("/")}` : key
  })
}))
vi.mock("@/features/settings/open-settings-focus", () => ({
  openSettingsFocus: mocks.openSettings
}))
vi.mock("../../page-find", () => ({
  PageFind: class {
    start = mocks.start
    stop = mocks.stop
    setQuery = mocks.setQuery
    step = mocks.step
    choose = mocks.choose
    getState = () => mocks.state
    subscribe = (listener: () => void) => {
      mocks.notify = listener
      return () => undefined
    }
  }
}))

import { FindPageSheet } from "../find-page-sheet"

const base: FindState = {
  page: "ready",
  query: "fridge",
  matches: [],
  current: 0,
  read: 0,
  total: 0,
  done: true
}
const match = (id: number, text: string, worded = false) => ({
  worded,
  item: {
    id,
    key: String(id),
    frameId: 0,
    text,
    heading: "Shaping",
    embedText: text,
    minor: false,
    away: 0
  }
})
const setState = (patch: Partial<FindState>) => {
  mocks.state = { ...base, ...patch }
  act(() => mocks.notify())
}
const open = (patch: Partial<FindState> = {}) => {
  mocks.state = { ...base, ...patch }
  const onClose = vi.fn()
  const view = render(<FindPageSheet onClose={onClose} />)
  return { onClose, ...view }
}

beforeEach(() => vi.clearAllMocks())

it("runs while it is open", () => {
  const { unmount } = open()
  expect(mocks.start).toHaveBeenCalledTimes(1)
  unmount()
  expect(mocks.stop).toHaveBeenCalledTimes(1)
})

it("lists matches, marks the current one and steps with the keyboard", () => {
  open({
    current: 1,
    matches: [match(0, "Same words here", true), match(1, "Kept cold")]
  })
  expect(screen.getByText("find_page.position 2/2")).toBeInTheDocument()
  const [first, second] = screen.getAllByRole("listitem")
  expect(first).toHaveTextContent("find_page.same_words")
  expect(second).toHaveTextContent("find_page.same_meaning")
  expect(second.querySelector("button")).toHaveAttribute("aria-current", "true")
  fireEvent.click(first.querySelector("button") as HTMLElement)
  expect(mocks.choose).toHaveBeenCalledWith(0)

  const input = screen.getByRole("textbox")
  fireEvent.keyDown(input, { key: "Enter" })
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true })
  fireEvent.keyDown(input, { key: "Enter", isComposing: true })
  expect(mocks.step.mock.calls).toEqual([[1], [-1]])
})

it("moves with the arrows and types into the box from anywhere", () => {
  open({ current: 0, matches: [match(0, "One"), match(1, "Two")] })
  expect(screen.getByText("find_page.move_hint")).toBeInTheDocument()
  const input = screen.getByRole("textbox")
  const [, second] = screen
    .getAllByRole("listitem")
    .map((row) => row.querySelector("button") as HTMLElement)
  /** False: the click does not take the focus out of the box. */
  expect(fireEvent.mouseDown(second)).toBe(false)

  expect(fireEvent.keyDown(input, { key: "ArrowDown" })).toBe(false)
  second.focus()
  fireEvent.keyDown(second, { key: "ArrowUp" })
  expect(mocks.step.mock.calls).toEqual([[1], [-1]])
  expect(input).toHaveFocus()

  /** Shift selects text, and an open word suggestion has the arrows. */
  fireEvent.keyDown(input, { key: "ArrowDown", shiftKey: true })
  fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true })
  second.focus()
  fireEvent.keyDown(second, { key: "Enter" })
  fireEvent.keyDown(second, { key: " " })
  fireEvent.keyDown(second, { key: "c", metaKey: true })
  expect(mocks.step).toHaveBeenCalledTimes(2)
  expect(second).toHaveFocus()
  fireEvent.keyDown(second, { key: "a" })
  expect(input).toHaveFocus()
})

it("starts a long passage near the shared word", () => {
  open({
    query: "refrigerate",
    matches: [match(0, `${"word ".repeat(80)}bakers refrigerate it`, true)]
  })
  const item = screen.getByRole("listitem")
  expect(item).toHaveTextContent(/…word .*bakers refrigerate it/)
  expect(item.textContent?.length).toBeLessThan(200)
})

it("shows reading progress, and says nothing fits only when it has finished", () => {
  open({ done: false, read: 180, total: 588 })
  expect(screen.getByText("find_page.reading 180/588")).toBeInTheDocument()
  expect(screen.queryByText("find_page.nothing")).toBeNull()
  setState({ done: true, read: 588, total: 588 })
  expect(screen.getByText("find_page.nothing")).toBeInTheDocument()
  setState({ wordsOnly: "language" })
  expect(screen.getByText("find_page.no_words")).toBeInTheDocument()
  expect(screen.getByText("find_page.words_only_language")).toBeInTheDocument()
})

it("explains a page it cannot search, with the way out", () => {
  open({ page: "off" })
  expect(screen.getByText("find_page.off")).toBeInTheDocument()
  fireEvent.click(screen.getByText("settings.shortcuts.open_settings"))
  expect(mocks.openSettings).toHaveBeenCalledWith("browser-tab-access")
  setState({ page: "excluded" })
  expect(
    screen.getByText("welcome.prompts.summarize.excluded")
  ).toBeInTheDocument()
  setState({ page: "ready", query: "" })
  expect(screen.getByText("find_page.intro")).toBeInTheDocument()
})

it("says when only the start of a very long PDF is searched", () => {
  open({ cutAt: { page: 700, pages: 900 } })
  expect(screen.getByText(/find_page\.pdf_cut/)).toBeInTheDocument()
})
