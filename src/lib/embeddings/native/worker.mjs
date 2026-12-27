import * as ort from "./runtime/ort.wasm.min.mjs"
import { Tokenizer } from "./runtime/tokenizers.mjs"

/** Single CPU thread inside an explicit local worker avoids blob proxy workers. */
ort.env.wasm.numThreads = 1
ort.env.wasm.proxy = false
ort.env.wasm.wasmPaths = new URL("./runtime/", import.meta.url).href
/** One loading promise per file, so a second request never loads it again. */
const loaded = new Map()
const once = (name, load) => {
  if (!loaded.has(name)) {
    const loading = load()
    loading.catch(() => loaded.delete(name))
    loaded.set(name, loading)
  }
  return loaded.get(name)
}
/** Relative URLs read files shipped inside the extension, never a remote model server. */
const json = async (name) => {
  const response = await fetch(new URL(`./model/${name}`, import.meta.url))
  if (!response.ok) throw new Error(`Missing ${name}`)
  return response.json()
}
/** Both models were trained on the same vocabulary, so they share this. */
const getTokenizer = () =>
  once("tokenizer", async () => {
    const [definition, config] = await Promise.all([
      json("tokenizer.json"),
      json("tokenizer_config.json")
    ])
    return new Tokenizer(definition, config)
  })
const getSession = (name) =>
  once(name, async () => {
    const response = await fetch(
      new URL(`./model/onnx/${name}.onnx`, import.meta.url)
    )
    if (!response.ok) throw new Error("Bundled model unavailable")
    return ort.InferenceSession.create(await response.arrayBuffer(), {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all"
    })
  })
/** Runs one unpadded sequence, and frees its memory once `read` has the result. */
async function infer(session, ids, types, read) {
  const tensor = (values) =>
    new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length])
  const feeds = {
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1))
  }
  if (session.inputNames.includes("token_type_ids"))
    feeds.token_type_ids = tensor(types)
  let outputs = {}
  try {
    outputs = await session.run(feeds)
    return read(outputs)
  } finally {
    for (const value of Object.values(feeds)) value.dispose()
    for (const value of Object.values(outputs)) value.dispose()
  }
}
const embedWindow = (session, ids) =>
  infer(
    session,
    ids,
    ids.map(() => 0),
    ({ last_hidden_state: hidden }) => {
      if (!hidden || hidden.dims.length !== 3 || hidden.dims[2] !== 384)
        throw new Error("Unexpected model output")
      const vector = Array.from({ length: 384 }, () => 0)
      // All tokens have mask=1 because this runs one unpadded sequence at a time.
      for (let t = 0; t < ids.length; t++)
        for (let d = 0; d < 384; d++)
          vector[d] += Number(hidden.data[t * 384 + d]) / ids.length
      const norm = Math.hypot(...vector)
      if (!Number.isFinite(norm) || norm === 0)
        throw new Error("Invalid embedding")
      for (let d = 0; d < 384; d++) vector[d] /= norm
      return vector
    }
  )
/** Cover every token, including long saved chunks, without changing stored text. */
async function embed(text, id) {
  const [tokenizer, session] = await Promise.all([
    getTokenizer(),
    getSession("model_quantized")
  ])
  const encoded = tokenizer.encode(text, { add_special_tokens: true }).ids
  const tokens = encoded.slice(1, -1)
  const vector = Array.from({ length: 384 }, () => 0)
  for (let offset = 0; offset < Math.max(1, tokens.length); offset += 254) {
    if (cancelled.has(id)) throw new Error("Cancelled")
    const window = tokens.slice(offset, offset + 254)
    const row = await embedWindow(session, [
      encoded[0],
      ...window,
      encoded.at(-1)
    ])
    const weight = Math.max(1, window.length)
    for (let d = 0; d < 384; d++) vector[d] += row[d] * weight
  }
  const norm = Math.hypot(...vector)
  if (!Number.isFinite(norm) || norm === 0) throw new Error("Invalid embedding")
  return vector.map((value) => value / norm)
}
/** The model reads 512 tokens: the question, the passage and three markers. */
const PAIR_TOKENS = 512
const QUESTION_TOKENS = 128
/** How well a passage answers a question, read together. Higher is better. */
async function score(query, passage, id) {
  const [tokenizer, session] = await Promise.all([
    getTokenizer(),
    getSession("reranker_quantized")
  ])
  /** Time can run out while the model loads. */
  if (cancelled.has(id)) throw new Error("Cancelled")
  const [start, ...rest] = tokenizer.encode(query, {
    add_special_tokens: true
  }).ids
  const end = rest.pop()
  const first = [start, ...rest.slice(0, QUESTION_TOKENS), end]
  const second = tokenizer
    .encode(passage, { add_special_tokens: true })
    .ids.slice(1, -1)
    .slice(0, PAIR_TOKENS - first.length - 1)
  return infer(
    session,
    [...first, ...second, end],
    [...first.map(() => 0), ...second.map(() => 1), 1],
    ({ logits }) => {
      const value = Number(logits?.data[0])
      if (logits?.data.length !== 1 || !Number.isFinite(value))
        throw new Error("Unexpected model output")
      return value
    }
  )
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
