import { describe, expect, it } from "vitest"
import { type JsonPiece, splitJson } from "../split-json"

const split = async (
  text: string | Uint8Array,
  chunk = 1 << 20,
  maxBytes?: number
): Promise<JsonPiece[]> => {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text
  const chunks = async function* () {
    for (let start = 0; start < bytes.length; start += chunk)
      yield bytes.subarray(start, start + chunk)
  }
  const pieces: JsonPiece[] = []
  for await (const piece of splitJson(chunks(), maxBytes)) pieces.push(piece)
  return pieces
}
const values = (pieces: JsonPiece[]) =>
  pieces.map((piece) =>
    "text" in piece ? JSON.parse(piece.text) : piece.error
  )

describe("splitJson", () => {
  const list = [
    { text: 'brackets ] } , and "quotes" \\' },
    { nested: [[1, 2], { deep: "é🙂漢" }] },
    7,
    null,
    "a, b]",
    []
  ]

  it.each([1, 2, 3, 7, 1 << 20])(
    "gives every element back when read %i bytes at a time",
    async (chunk) => {
      expect(values(await split(JSON.stringify(list), chunk))).toEqual(list)
      expect(values(await split(JSON.stringify(list, null, 2), chunk))).toEqual(
        list
      )
    }
  )

  it("reads one object, one object per line, a byte order mark and an empty list", async () => {
    expect(values(await split('{"a":1}'))).toEqual([{ a: 1 }])
    expect(values(await split('{"a":1}\n{"a":2}\n'))).toEqual([
      { a: 1 },
      { a: 2 }
    ])
    expect(values(await split('\ufeff[{"a":1}]'))).toEqual([{ a: 1 }])
    expect(await split("[ ]")).toEqual([])
  })

  it("reports a file that was cut off once and keeps what came before", async () => {
    expect(values(await split('[{"a":1},{"a":"unfin'))).toEqual([
      { a: 1 },
      "broken"
    ])
    expect(values(await split('[{"a":1},'))).toEqual([{ a: 1 }, "broken"])
  })

  it("skips an element that is too long or too deep and goes on", async () => {
    const long = `[{"a":"${"x".repeat(200)}"},{"a":2}]`
    expect(values(await split(long, 16, 100))).toEqual(["too_large", { a: 2 }])
    const deep = `[${"[".repeat(200_000)}${"]".repeat(200_000)},{"a":2}]`
    expect(values(await split(deep))).toEqual(["too_large", { a: 2 }])
  })

  it("refuses a file that is not JSON", async () => {
    for (const text of ["", "<html></html>", "hello", '"text"'])
      await expect(split(text)).rejects.toMatchObject({ code: "unrecognized" })
  })
})
