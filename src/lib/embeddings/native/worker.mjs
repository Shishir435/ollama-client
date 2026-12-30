import * as ort from "./runtime/ort.wasm.min.mjs"
import { Tokenizer } from "./runtime/tokenizers.mjs"

/** An explicit local worker avoids blob proxy workers. Its page picks threads. */
ort.env.wasm.numThreads =
  Number(new URL(import.meta.url).searchParams.get("threads")) || 1
ort.env.wasm.proxy = false
ort.env.wasm.wasmPaths = new URL("./runtime/", import.meta.url).href
let loading
/** Relative URLs read files shipped inside the extension, never a remote model server. */
const json = async (name) => {
  const response = await fetch(new URL(`./model/${name}`, import.meta.url))
  if (!response.ok) throw new Error(`Missing ${name}`)
  return response.json()
}
async function initialize() {
  const [definition, config] = await Promise.all([
    json("tokenizer.json"),
    json("tokenizer_config.json")
  ])
  const response = await fetch(
    new URL("./model/onnx/model_quantized.onnx", import.meta.url)
  )
  if (!response.ok) throw new Error("Bundled model unavailable")
  return {
    tokenizer: new Tokenizer(definition, config),
    session: await ort.InferenceSession.create(await response.arrayBuffer(), {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all"
    })
  }
}
/** Kept once it works; a failed load is tried again by the next text. */
const load = () => {
  loading ??= initialize().catch((error) => {
    loading = undefined
    throw error
  })
  return loading
}
/** Runs one unpadded sequence, and frees its memory once `read` has the result. */
async function infer(session, ids, read) {
  const length = ids.length
  const tensor = (values) =>
    new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, length])
  const feeds = {
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1))
  }
  if (session.inputNames.includes("token_type_ids"))
    feeds.token_type_ids = tensor(ids.map(() => 0))
  let outputs = {}
  try {
    outputs = await session.run(feeds)
    const hidden = outputs.last_hidden_state
    if (!hidden || hidden.dims.length !== 3 || hidden.dims[2] !== 384)
      throw new Error("Unexpected model output")
    return read(hidden.data)
  } finally {
    for (const value of Object.values(feeds)) value.dispose()
    for (const value of Object.values(outputs)) value.dispose()
  }
}
const embedWindow = (session, ids) =>
  infer(session, ids, (hidden) => {
    const length = ids.length
    const vector = Array.from({ length: 384 }, () => 0)
    // All tokens have mask=1 because this runs one unpadded sequence at a time.
    for (let t = 0; t < length; t++)
      for (let d = 0; d < 384; d++)
        vector[d] += Number(hidden[t * 384 + d]) / length
    const norm = Math.hypot(...vector)
    if (!Number.isFinite(norm) || norm === 0)
      throw new Error("Invalid embedding")
    for (let d = 0; d < 384; d++) vector[d] /= norm
    return vector
  })
/** The text in pieces the model can read, each with its start and end marker. */
const windowsOf = (encoded) => {
  const tokens = encoded.slice(1, -1)
  const windows = []
  for (let offset = 0; offset < Math.max(1, tokens.length); offset += 254)
    windows.push([
      encoded[0],
      ...tokens.slice(offset, offset + 254),
      encoded.at(-1)
    ])
  return windows
}
/** Cover every token, including long saved chunks, without changing stored text. */
async function embed(text, id) {
  const { tokenizer, session } = await load()
  const encoded = tokenizer.encode(text, { add_special_tokens: true }).ids
  const vector = Array.from({ length: 384 }, () => 0)
  for (const window of windowsOf(encoded)) {
    if (cancelled.has(id)) throw new Error("Cancelled")
    const row = await embedWindow(session, window)
    const weight = Math.max(1, window.length - 2)
    for (let d = 0; d < 384; d++) vector[d] += row[d] * weight
  }
  const norm = Math.hypot(...vector)
  if (!Number.isFinite(norm) || norm === 0) throw new Error("Invalid embedding")
  return vector.map((value) => value / norm)
}
/** Each token's own vector, at length one. */
const readTokens = (session, ids) =>
  infer(session, ids, (hidden) => {
    const rows = Float32Array.from(hidden)
    for (let start = 0; start < rows.length; start += 384) {
      let sum = 0
      for (let d = 0; d < 384; d++) sum += rows[start + d] ** 2
      const norm = Math.sqrt(sum) || 1
      for (let d = 0; d < 384; d++) rows[start + d] /= norm
    }
    return rows
  })
/** Words every question has say little about which passage answers it. */
const COMMON = new Set(
  "a an and are as at be by can did do does for from had has have how i if in is it its many much my of on or that the their there these this to was were what when where which who whom whose why will with".split(
    " "
  )
)
const weigh = (token) =>
  !/[\p{L}\p{N}]/u.test(token) ? 0 : COMMON.has(token) ? 0.2 : 1
/** One question meets many passages, so it is read once. */
let question
const readQuestion = async (query) => {
  if (question?.query === query) return question
  const { tokenizer, session } = await load()
  const { ids, tokens } = tokenizer.encode(query, { add_special_tokens: true })
  const [window] = windowsOf(ids)
  /** The first and last are markers, not words. */
  const weights = window.map((_, index) =>
    index && index < window.length - 1 ? weigh(tokens[index]) : 0
  )
  question = { query, weights, rows: await readTokens(session, window) }
  return question
}
/**
 * How well a passage covers a question, word by word. One vector for a whole
 * passage blurs its details, so each word of the question looks for its closest
 * word in the passage, in context.
 */
async function score(query, passage, id) {
  const { tokenizer, session } = await load()
  /** Time can run out while the model loads. */
  if (cancelled.has(id)) throw new Error("Cancelled")
  const { weights, rows } = await readQuestion(query)
  const best = weights.map(() => 0)
  const encoded = tokenizer.encode(passage, { add_special_tokens: true }).ids
  for (const window of windowsOf(encoded)) {
    if (cancelled.has(id)) throw new Error("Cancelled")
    const words = await readTokens(session, window)
    weights.forEach((weight, index) => {
      if (!weight) return
      for (let start = 0; start < words.length; start += 384) {
        let closeness = 0
        for (let d = 0; d < 384; d++)
          closeness += rows[index * 384 + d] * words[start + d]
        if (closeness > best[index]) best[index] = closeness
      }
    })
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  if (!total) return 0
  return best.reduce((sum, value, i) => sum + value * weights[i], 0) / total
}
const isText = (value) => typeof value === "string" && value.length <= 200000
const requests = new Set()
const cancelled = new Set()
let queue = Promise.resolve()
self.onmessage = ({ data }) => {
  if (data.cancel) {
    if (requests.has(data.id)) cancelled.add(data.id)
    return
  }
  requests.add(data.id)
  queue = queue.then(async () => {
    try {
      const ranking = data.query !== undefined
      if (!isText(data.text) || (ranking && !isText(data.query)))
        throw new Error("Invalid input")
      if (cancelled.has(data.id)) throw new Error("Cancelled")
      self.postMessage(
        ranking
          ? { id: data.id, score: await score(data.query, data.text, data.id) }
          : { id: data.id, vector: await embed(data.text, data.id) }
      )
    } catch {
      self.postMessage({
        id: data.id,
        error: "Bundled model failed"
      })
    } finally {
      requests.delete(data.id)
      cancelled.delete(data.id)
    }
  })
}
