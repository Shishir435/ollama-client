import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  type PageReading,
  type PaintRequest,
  PORT_NAME,
  startPageScript
} from "../page-script"

type Listener<T> = (value: T) => void

class FakeHighlight {
  priority = 0
  readonly ranges: Range[]
  constructor(...ranges: Range[]) {
    this.ranges = ranges
  }
}

const highlights = new Map<string, FakeHighlight>()
const painted = (name: string) => highlights.get(name)?.ranges.map(String)

const connect = (name = PORT_NAME) => {
  let connected: Listener<unknown> = () => undefined
  let request: Listener<PaintRequest> = () => undefined
  let disconnected = () => {}
  vi.stubGlobal("chrome", {
    runtime: {
      onConnect: {
        addListener: (listener: Listener<unknown>) => {
          connected = listener
        }
      }
    }
  })
  const readings: PageReading[] = []
  startPageScript()
  connected({
    name,
    postMessage: (reading: PageReading) => readings.push(reading),
    disconnect: vi.fn(),
    onMessage: {
      addListener: (listener: Listener<PaintRequest>) => {
        request = listener
      }
    },
    onDisconnect: {
      addListener: (listener: () => void) => {
        disconnected = listener
      }
    }
  })
  return {
    readings,
    leave: () => disconnected(),
    paint: (patch: Partial<PaintRequest> = {}) =>
      request({
        type: "paint",
        version: 1,
        ids: [0, 1],
        words: [],
        current: 0,
        ...patch
      })
  }
}

const LONG = "This sentence is here to make the paragraph long enough. "
const scrollIntoView = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  highlights.clear()
  scrollIntoView.mockReset()
  vi.stubGlobal("CSS", { highlights })
  vi.stubGlobal("Highlight", FakeHighlight)
  Element.prototype.scrollIntoView = scrollIntoView
  document.documentElement.lang = "en"
  document.body.innerHTML = `<p id="a">First. ${LONG.repeat(5)}</p>
    <p id="b">Second. ${LONG.repeat(5)}</p>`
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const change = async (edit: () => void) => {
  edit()
  await vi.advanceTimersByTimeAsync(700)
}

describe("the page side of finding", () => {
  it("answers only its own connection", () => {
    expect(connect("something-else").readings).toEqual([])
    const [reading] = connect().readings
    expect(reading).toMatchObject({ version: 1, lang: "en" })
    expect(reading.passages.map(({ id }) => id)).toEqual([0, 1])
  })

  it("paints the matches, the current one and the shared words", () => {
    const { paint, leave } = connect()
    paint({ words: ["second"] })
    expect(painted("olc-find")).toHaveLength(2)
    expect(painted("olc-find-current")?.[0]).toMatch(/^First\./)
    expect(painted("olc-find-word")).toEqual(["Second"])
    leave()
    expect(highlights.size).toBe(0)
  })

  it("scrolls when asked, and follows better matches until the reader moves", () => {
    const { paint } = connect()
    paint()
    expect(scrollIntoView).not.toHaveBeenCalled()
    paint({ reveal: "auto" })
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event("wheel"))
    paint({ reveal: "auto", current: 1 })
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    paint({ reveal: "asked", current: 1 })
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
  })

  it("reads a changed page again and ignores ids from before", async () => {
    const { readings, paint } = connect()
    await change(() => {
      document.body.innerHTML = "<p>Something new.</p>"
    })
    expect(readings.at(-1)).toMatchObject({
      version: 2,
      passages: [{ text: "Something new." }]
    })
    paint({ version: 1 })
    expect(highlights.size).toBe(0)
  })

  it("paints again when the page redraws the same words", async () => {
    const { readings, paint } = connect()
    paint()
    await change(() => {
      const { innerHTML } = document.body
      document.body.innerHTML = innerHTML
    })
    expect(readings).toHaveLength(1)
    const range = highlights.get("olc-find-current")?.ranges[0]
    expect(range?.startContainer.isConnected).toBe(true)
  })

  it("reads a page that never stops changing", async () => {
    const { readings } = connect()
    for (let step = 0; step < 10; step++) {
      document.body.append(`tick ${step} `)
      await vi.advanceTimersByTimeAsync(400)
    }
    expect(readings.length).toBeGreaterThan(1)
  })

  it("selects the current match where highlights are missing", () => {
    vi.stubGlobal("CSS", {})
    const { paint, leave } = connect()
    paint()
    expect(String(getSelection())).toMatch(/^First\./)
    leave()
    expect(getSelection()?.rangeCount).toBe(0)
  })
})
