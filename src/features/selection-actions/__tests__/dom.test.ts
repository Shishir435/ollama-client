import { afterEach, describe, expect, it, vi } from "vitest"
import {
  focusSelectionAnchor,
  getRangeRect,
  pickReturnFocusTarget,
  getSelectionCapture,
  insertAfterContentEditableSelection,
  insertAfterEditableSelection,
  isEditableInput,
  isSameSelection,
  replaceContentEditableSelection,
  replaceEditableSelection,
  toSelectionPayload
} from "../dom"

/** Tests run in random order, so none may leave a selected field behind. */
afterEach(() => {
  document.body.replaceChildren()
})

describe("selection action DOM helpers", () => {
  it("replaces textarea selection and dispatches edit events", () => {
    const textarea = document.createElement("textarea")
    textarea.value = "hello rough world"
    textarea.setSelectionRange(6, 11)

    const inputListener = vi.fn()
    const changeListener = vi.fn()
    textarea.addEventListener("input", inputListener)
    textarea.addEventListener("change", changeListener)

    expect(replaceEditableSelection(textarea, "clean")).toBe(true)
    expect(textarea.value).toBe("hello clean world")
    expect(textarea.selectionStart).toBe(11)
    expect(inputListener).toHaveBeenCalledOnce()
    expect(changeListener).toHaveBeenCalledOnce()
  })

  describe("when the browser can type the text itself", () => {
    const originalExecCommand = document.execCommand
    afterEach(() => {
      document.execCommand = originalExecCommand
    })

    const editWith = (type: (target: HTMLTextAreaElement) => boolean) => {
      const textarea = document.createElement("textarea")
      textarea.value = "hello rough world"
      textarea.setSelectionRange(6, 11)
      const inputListener = vi.fn()
      textarea.addEventListener("input", inputListener)
      const execCommand = vi.fn(() => type(textarea))
      document.execCommand = execCommand
      const replaced = replaceEditableSelection(textarea, "clean")
      return { textarea, inputListener, execCommand, replaced }
    }

    it("leaves the edit to it, so the page's own undo keeps working", () => {
      const { textarea, inputListener, execCommand, replaced } = editWith(
        (target) => {
          target.setRangeText("clean", 6, 11, "end")
          return true
        }
      )
      expect(replaced).toBe(true)
      expect(execCommand).toHaveBeenCalledWith("insertText", false, "clean")
      expect(textarea.value).toBe("hello clean world")
      expect(inputListener).not.toHaveBeenCalled()
    })

    it("writes the text when it claims success but changed nothing", () => {
      const { textarea, inputListener } = editWith(() => true)
      expect(textarea.value).toBe("hello clean world")
      expect(inputListener).toHaveBeenCalledOnce()
    })
  })

  it("replaceEditableSelection returns false when selection start equals end", () => {
    const input = document.createElement("input")
    input.value = "hello"
    input.setSelectionRange(3, 3)
    expect(replaceEditableSelection(input, "x")).toBe(false)
    expect(input.value).toBe("hello")
  })

  it("inserts below textarea selection without replacing text", () => {
    const input = document.createElement("textarea")
    input.value = "first line"
    input.setSelectionRange(5, 5)

    expect(insertAfterEditableSelection(input, "second line")).toBe(true)
    expect(input.value).toBe("first\nsecond line line")
  })

  it("allows replace but hides insert for single-line input selection", () => {
    const input = document.createElement("input")
    input.value = "hello rough world"
    document.body.append(input)
    input.focus()
    input.setSelectionRange(6, 11)

    const capture = getSelectionCapture(document)

    expect(capture?.selectionType).toBe("input")
    expect(capture?.canReplace).toBe(true)
    expect(capture?.canInsert).toBe(false)

    input.remove()
  })

  it("allows replace and insert for textarea selection", () => {
    const textarea = document.createElement("textarea")
    textarea.value = "hello rough world"
    document.body.append(textarea)
    textarea.focus()
    textarea.setSelectionRange(6, 11)

    const capture = getSelectionCapture(document)

    expect(capture?.selectionType).toBe("textarea")
    expect(capture?.canReplace).toBe(true)
    expect(capture?.canInsert).toBe(true)

    textarea.remove()
  })

  it("returns null getSelectionCapture when nothing selected", () => {
    expect(getSelectionCapture(document)).toBeNull()
  })

  it("returns null getSelectionCapture for empty textarea selection (cursor only)", () => {
    const textarea = document.createElement("textarea")
    textarea.value = "hello"
    document.body.append(textarea)
    textarea.focus()
    textarea.setSelectionRange(2, 2)

    expect(getSelectionCapture(document)).toBeNull()
    textarea.remove()
  })

  it("maps SelectionCapture to SelectionPayload via toSelectionPayload", () => {
    const textarea = document.createElement("textarea")
    textarea.value = "pick me"
    document.body.append(textarea)
    textarea.focus()
    textarea.setSelectionRange(0, 7)

    const capture = getSelectionCapture(document)
    expect(capture).not.toBeNull()
    if (!capture) return

    const mockDoc = {
      location: { href: "https://example.com/page" },
      title: "Test Page"
    } as unknown as Document

    const payload = toSelectionPayload(capture, mockDoc)
    expect(payload.selectedText).toBe("pick me")
    expect(payload.pageUrl).toBe("https://example.com/page")
    expect(payload.pageTitle).toBe("Test Page")
    expect(payload.selectionType).toBe("textarea")
    expect(payload.canReplace).toBe(true)
    expect(payload.canInsert).toBe(true)

    textarea.remove()
  })

  it("isEditableInput accepts textarea and text input", () => {
    const textarea = document.createElement("textarea")
    const textInput = document.createElement("input")
    textInput.type = "text"
    expect(isEditableInput(textarea)).toBe(true)
    expect(isEditableInput(textInput)).toBe(true)
  })

  it("isEditableInput rejects button, checkbox, file, password, submit inputs", () => {
    for (const type of ["button", "checkbox", "file", "password", "submit"]) {
      const input = document.createElement("input")
      input.type = type
      expect(isEditableInput(input), `type=${type}`).toBe(false)
    }
    expect(isEditableInput(null)).toBe(false)
    expect(isEditableInput(document.createElement("div"))).toBe(false)
  })

  it("preserves heading element when replacing contenteditable text", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    editor.innerHTML = "<h2>Old heading</h2>"
    document.body.append(editor)

    const heading = editor.querySelector("h2")
    const textNode = heading?.firstChild
    expect(heading).toBeTruthy()
    expect(textNode).toBeTruthy()

    const range = document.createRange()
    range.setStart(textNode as Text, 0)
    range.setEnd(textNode as Text, "Old heading".length)

    expect(replaceContentEditableSelection(range, editor, "New heading")).toBe(
      true
    )
    expect(editor.querySelector("h2")?.textContent).toBe("New heading")
    expect(editor.querySelector("h2")).toBe(heading)

    editor.remove()
  })

  it("rejects multi-block contenteditable range for replace", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    editor.innerHTML = "<p>First para</p><p>Second para</p>"
    document.body.append(editor)

    const [p1, p2] = editor.querySelectorAll("p")
    const range = document.createRange()
    range.setStart(p1.firstChild as Text, 0)
    range.setEnd(p2.firstChild as Text, 6)

    expect(replaceContentEditableSelection(range, editor, "nope")).toBe(false)
    editor.remove()
  })

  it("inserts text after contenteditable selection with a <br> line break", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    editor.innerHTML = "<p>Hello world</p>"
    document.body.append(editor)

    const textNode = editor.querySelector("p")?.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, 0)
    range.setEnd(textNode, 5)

    expect(insertAfterContentEditableSelection(range, editor, "inserted")).toBe(
      true
    )
    const p = editor.querySelector("p")
    expect(p).not.toBeNull()
    if (!p) return
    const br = p.querySelector("br")
    expect(br).not.toBeNull()
    const textAfterBr = br?.nextSibling as Text
    expect(textAfterBr?.nodeType).toBe(Node.TEXT_NODE)
    expect(textAfterBr?.textContent).toBe("inserted")

    editor.remove()
  })

  it("rejects multi-block range in insertAfterContentEditableSelection", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    editor.innerHTML = "<p>First</p><p>Second</p>"
    document.body.append(editor)

    const [p1, p2] = editor.querySelectorAll("p")
    const range = document.createRange()
    range.setStart(p1.firstChild as Text, 0)
    range.setEnd(p2.firstChild as Text, 3)

    expect(insertAfterContentEditableSelection(range, editor, "x")).toBe(false)
    editor.remove()
  })

  it("getRangeRect falls back to getClientRects when getBoundingClientRect is zero", () => {
    const div = document.createElement("div")
    div.textContent = "test"
    document.body.append(div)

    const range = document.createRange()
    range.selectNodeContents(div)

    vi.spyOn(range, "getBoundingClientRect").mockReturnValue({
      width: 0,
      height: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect)
    vi.spyOn(range, "getClientRects").mockReturnValue([
      {
        width: 50,
        height: 20,
        top: 10,
        left: 5,
        right: 55,
        bottom: 30,
        x: 5,
        y: 10,
        toJSON: () => ({})
      }
    ] as unknown as DOMRectList)

    const rect = getRangeRect(range)
    expect(rect).not.toBeNull()
    expect(rect?.width).toBe(50)

    div.remove()
  })

  it("getRangeRect returns null when all rects are zero", () => {
    const div = document.createElement("div")
    document.body.append(div)

    const range = document.createRange()
    range.selectNodeContents(div)

    vi.spyOn(range, "getBoundingClientRect").mockReturnValue({
      width: 0,
      height: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect)
    vi.spyOn(range, "getClientRects").mockReturnValue(
      [] as unknown as DOMRectList
    )

    expect(getRangeRect(range)).toBeNull()
    div.remove()
  })
})

describe("isSameSelection", () => {
  const field = (selectionEnd: number) => {
    const textarea = document.querySelector("textarea")!
    textarea.setSelectionRange(0, selectionEnd)
    textarea.focus()
    return getSelectionCapture()!
  }

  it("is true until the text or its place changes", () => {
    document.body.innerHTML = "<textarea>one two one</textarea>"
    const first = field(3)
    expect(isSameSelection(first, field(3))).toBe(true)
    expect(isSameSelection(first, field(7))).toBe(false)
    expect(
      isSameSelection(first, {
        ...first,
        rect: { ...first.rect, top: first.rect.top + 10 }
      })
    ).toBe(false)
    expect(
      isSameSelection(first, { ...first, selectionStart: 8, selectionEnd: 11 })
    ).toBe(false)
  })
})

describe("focusSelectionAnchor", () => {
  it("focuses the element holding the selection and releases it on blur", () => {
    const paragraph = document.createElement("p")
    paragraph.textContent = "Tide pools are small basins."
    document.body.append(paragraph)
    const range = document.createRange()
    range.setStart(paragraph.firstChild as Text, 0)
    range.setEnd(paragraph.firstChild as Text, 4)

    expect(focusSelectionAnchor(range)).toBe(true)
    expect(document.activeElement).toBe(paragraph)
    expect(paragraph.getAttribute("tabindex")).toBe("-1")

    paragraph.blur()
    expect(paragraph.hasAttribute("tabindex")).toBe(false)
    paragraph.remove()
  })

  it("keeps an element's own tabindex", () => {
    const region = document.createElement("div")
    region.setAttribute("tabindex", "0")
    region.textContent = "Selectable"
    document.body.append(region)
    const range = document.createRange()
    range.selectNodeContents(region)

    expect(focusSelectionAnchor(range)).toBe(true)
    region.blur()
    expect(region.getAttribute("tabindex")).toBe("0")
    region.remove()
  })

  it("does nothing without a range", () => {
    expect(focusSelectionAnchor(undefined)).toBe(false)
  })
})

describe("pickReturnFocusTarget", () => {
  it("treats body focus as nothing to return to", () => {
    expect(pickReturnFocusTarget({}, document.body, null)).toBeNull()
  })

  it("prefers the edited field, then the focused control, never the overlay host", () => {
    const field = document.createElement("textarea")
    const button = document.createElement("button")
    const host = document.createElement("div")
    expect(pickReturnFocusTarget({ editableTarget: field }, button, host)).toBe(
      field
    )
    expect(pickReturnFocusTarget({}, button, host)).toBe(button)
    expect(pickReturnFocusTarget({}, host, host)).toBeNull()
  })

  it("uses the composed range for a selection inside a shadow root", () => {
    const host = document.createElement("div")
    const shadow = host.attachShadow({ mode: "open" })
    const inner = document.createElement("p")
    inner.textContent = "inside shadow"
    shadow.append(inner)
    document.body.append(host)

    const innerRange = document.createRange()
    innerRange.selectNodeContents(inner)
    const innerRect = new DOMRect(10, 20, 100, 16)
    innerRange.getBoundingClientRect = () => innerRect
    const hostRange = document.createRange()
    hostRange.selectNode(host)
    hostRange.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600)

    const selection = {
      toString: () => "inside shadow",
      rangeCount: 1,
      getRangeAt: () => hostRange,
      anchorNode: host,
      focusNode: host,
      getComposedRanges: () => [
        {
          startContainer: inner.firstChild,
          startOffset: 0,
          endContainer: inner.firstChild,
          endOffset: 6
        }
      ]
    }
    const doc = {
      activeElement: null,
      defaultView: { getSelection: () => selection },
      createRange: () => {
        const range = document.createRange()
        range.getBoundingClientRect = () => innerRect
        return range
      }
    } as unknown as Document

    expect(getSelectionCapture(doc)?.rect).toBe(innerRect)

    host.remove()
  })
})
