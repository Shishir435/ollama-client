import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  type PageMessage,
  type PageReading,
  type PaintRequest,
  type AccessReply,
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

let leaveAll: (() => void)[] = []
const connect = (name = PORT_NAME, allow = (_url: string) => true) => {
  let connected: Listener<unknown> = () => undefined
  let request: Listener<PaintRequest | AccessReply> = () => undefined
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
  let framesLoaded = 0
  startPageScript()
  connected({
    name,
    postMessage: (message: PageMessage) => {
      if (message.type === "address") {
        const { url } = message
        request({ type: "access", url, allowed: allow(url) })
      } else if (message.type === "frames") framesLoaded++
      else readings.push(message)
    },
    disconnect: vi.fn(),
    onMessage: {
      addListener: (listener: Listener<PaintRequest | AccessReply>) => {
        request = listener
      }
    },
    onDisconnect: {
      addListener: (listener: () => void) => {
        disconnected = listener
        leaveAll.push(listener)
      }
    }
  })
  return {
    readings,
    framesLoaded: () => framesLoaded,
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
  for (const leave of leaveAll) leave()
  leaveAll = []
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

  it("sends no text from a refused address, and sends it again after that", async () => {
    const asked: string[] = []
    const { readings, paint } = connect(PORT_NAME, (url) => {
      asked.push(url)
      return !url.endsWith("#account")
    })
    const start = location.href
    expect(readings).toHaveLength(1)
    paint()
    const { innerHTML } = document.body
    await change(() => {
      location.hash = "#account"
      document.body.innerHTML = "<p>Balance: 12 euros.</p>"
    })
    expect(readings).toHaveLength(1)
    expect(highlights.size).toBe(0)
    await change(() => document.body.append("More."))
    /** Asked once for each address, however often the page changes. */
    expect(asked).toEqual([start, `${start}#account`])
    await change(() => {
      history.replaceState(null, "", start)
      document.body.innerHTML = innerHTML
    })
    expect(readings).toHaveLength(2)
    expect(readings[1].passages).toEqual(readings[0].passages)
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

  it("reads text that is unfolded or shown without being added", async () => {
    document.body.innerHTML = `<details><summary>More</summary><p>Folded.</p></details>
      <p id="tab" style="display: none">Second tab.</p>`
    const { readings } = connect()
    const text = () =>
      readings
        .at(-1)
        ?.passages.map((item) => item.text)
        .join()
    expect(text()).not.toMatch(/Folded|Second/)
    await change(() =>
      document.querySelector("details")?.toggleAttribute("open")
    )
    expect(text()).toContain("Folded.")
    await change(() =>
      document.querySelector("#tab")?.setAttribute("style", "display: block")
    )
    expect(text()).toContain("Second tab.")
  })

  it("ignores an element that only moves, and leaves its own paint alone", async () => {
    const styles = vi.spyOn(window, "getComputedStyle")
    const { paint } = connect()
    paint()
    const before = highlights.get("olc-find")
    styles.mockClear()
    await change(() =>
      document.querySelector("#a")?.setAttribute("style", "top: 3px")
    )
    expect(styles).not.toHaveBeenCalled()
    await change(() => document.querySelector("#a")?.classList.add("hover"))
    expect(styles).toHaveBeenCalled()
    expect(highlights.get("olc-find")).toBe(before)
    styles.mockRestore()
  })

  it("reads changes inside a shadow root, until the panel leaves", async () => {
    document.body.innerHTML = "<x-card></x-card>"
    const root = document
      .querySelector("x-card")
      ?.attachShadow({ mode: "open" }) as ShadowRoot
    root.innerHTML = "<p>Old card.</p>"
    const { readings, leave } = connect()
    await change(() => {
      root.innerHTML = "<p>New card.</p>"
    })
    expect(readings.at(-1)?.passages[0].text).toBe("New card.")
    leave()
    await change(() => {
      root.innerHTML = "<p>Later card.</p>"
    })
    expect(readings).toHaveLength(2)
  })

  it("tells once when embedded frames have loaded, also in a shadow root", async () => {
    document.body.innerHTML = "<x-card></x-card><img>"
    const root = document
      .querySelector("x-card")
      ?.attachShadow({ mode: "open" }) as ShadowRoot
    const { framesLoaded, leave } = connect()
    const loaded = (parent: Node) => {
      const frame = document.createElement("iframe")
      parent.appendChild(frame)
      frame.dispatchEvent(new Event("load"))
    }
    const settle = () => vi.advanceTimersByTimeAsync(400)
    await settle()
    const start = framesLoaded()
    document.querySelector("img")?.dispatchEvent(new Event("load"))
    await settle()
    expect(framesLoaded()).toBe(start)
    loaded(document.body)
    loaded(document.body)
    await settle()
    expect(framesLoaded()).toBe(start + 1)
    loaded(root)
    await settle()
    expect(framesLoaded()).toBe(start + 2)
    loaded(document.body)
    leave()
    await settle()
    expect(framesLoaded()).toBe(start + 2)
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
