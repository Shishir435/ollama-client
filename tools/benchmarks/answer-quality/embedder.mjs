/**
 * The bundled embedding model in Node: the same file, tokenizer, windows,
 * pooling and passage scores as `src/lib/embeddings/native/worker.mjs`. Results
 * are cached on disk, so versions that cut the same passages share the work.
 */
import { createHash } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync
} from "node:fs"
import { availableParallelism } from "node:os"
import path from "node:path"
import { Tokenizer } from "@huggingface/tokenizers"
import * as ort from "onnxruntime-web"

const WINDOW = 254
const DIMENSIONS = 384
const model = path.resolve(".cache/bundled-embeddings")
const folder = path.resolve(".cache/answer-quality/embeddings")
const read = (name) => JSON.parse(readFileSync(path.join(model, name), "utf8"))
const unit = (vector) => {
  const length = Math.hypot(...vector)
  return vector.map((value) => value / length)
}

const cache = new Map()
mkdirSync(folder, { recursive: true })
for (const name of readdirSync(folder))
  for (const line of readFileSync(path.join(folder, name), "utf8").split("\n"))
    try {
      if (line) cache.set(...JSON.parse(line))
    } catch {
      /* A stopped run leaves half a line at the end. */
    }
const own = path.join(folder, `${process.env.QUALITY_JOB ?? "main"}.jsonl`)
const remember = (key, value) => {
  cache.set(key, value)
  appendFileSync(own, `${JSON.stringify([key, value])}\n`)
}

let loading
const load = async () => {
  if (!existsSync(path.join(model, "onnx/model_quantized.onnx")))
    throw new Error("Run `pnpm generate:resources` first.")
  /** Several versions are measured at once. */
  ort.env.wasm.numThreads = Math.max(1, Math.floor(availableParallelism() / 4))
  return {
    tokenizer: new Tokenizer(
      read("tokenizer.json"),
      read("tokenizer_config.json")
    ),
    session: await ort.InferenceSession.create(
      readFileSync(path.join(model, "onnx/model_quantized.onnx")),
      { executionProviders: ["wasm"], graphOptimizationLevel: "all" }
    )
  }
}

/** Every token's vector, one after another, copied before its memory is freed. */
const infer = async (session, ids) => {
  const tensor = (values) =>
    new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length])
  const feeds = {
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1))
  }
  if (session.inputNames.includes("token_type_ids"))
    feeds.token_type_ids = tensor(ids.map(() => 0))
  let outputs = {}
  try {
    outputs = await session.run(feeds)
    return outputs.last_hidden_state.data.slice()
  } finally {
    for (const value of Object.values(feeds)) value.dispose()
    for (const value of Object.values(outputs)) value.dispose()
  }
}

const embedWindow = async (session, ids) => {
  const data = await infer(session, ids)
  const sum = Array.from({ length: DIMENSIONS }, () => 0)
  for (let at = 0; at < data.length; at++) sum[at % DIMENSIONS] += data[at]
  return unit(sum)
}

const windowsOf = (ids) => {
  const tokens = ids.slice(1, -1)
  const windows = []
  for (let at = 0; at < Math.max(1, tokens.length); at += WINDOW)
    windows.push([ids[0], ...tokens.slice(at, at + WINDOW), ids.at(-1)])
  return windows
}

/** Set to embed with an Ollama model instead, as someone who switched would. */
const server = process.env.QUALITY_EMBEDDER

const embedOnServer = async (text) => {
  const key = createHash("sha1").update(`${server}\n${text}`).digest("hex")
  const known = cache.get(key)
  if (known) return known
  const response = await fetch(`${process.env.QUALITY_OLLAMA}/api/embed`, {
    method: "POST",
    body: JSON.stringify({ model: server, input: text })
  })
  if (!response.ok) throw new Error(await response.text())
  const vector = unit((await response.json()).embeddings[0])
  remember(
    key,
    vector.map((value) => +value.toFixed(6))
  )
  return vector
}

export const embed = async (text) => {
  if (server) return embedOnServer(text)
  const key = createHash("sha1").update(text).digest("hex")
  const known = cache.get(key)
  if (known) return known
  loading ??= load()
  const { tokenizer, session } = await loading
  const { ids } = tokenizer.encode(text, { add_special_tokens: true })
  const sum = Array.from({ length: DIMENSIONS }, () => 0)
  for (const window of windowsOf(ids)) {
    const row = await embedWindow(session, window)
    row.forEach((value, index) => {
      sum[index] += value * Math.max(1, window.length - 2)
    })
  }
  const vector = unit(sum)
  remember(
    key,
    vector.map((value) => +value.toFixed(6))
  )
  return vector
}

/** The same words count less here as in the worker. */
const COMMON = new Set(
  "a an and are as at be by can did do does for from had has have how i if in is it its many much my of on or that the their there these this to was were what when where which who whom whose why will with".split(
    " "
  )
)
const weigh = (token) =>
  !/[\p{L}\p{N}]/u.test(token) ? 0 : COMMON.has(token) ? 0.2 : 1

/** Questions about one page meet the same passages again. */
const readings = new Map()
const readTokens = async (text) => {
  const known = readings.get(text)
  if (known) return known
  loading ??= load()
  const { tokenizer, session } = await loading
  const { ids, tokens } = tokenizer.encode(text, { add_special_tokens: true })
  const windows = []
  for (const window of windowsOf(ids)) {
    const rows = await infer(session, window)
    for (let start = 0; start < rows.length; start += DIMENSIONS) {
      const row = rows.subarray(start, start + DIMENSIONS)
      const length = Math.hypot(...row) || 1
      row.forEach((value, index) => {
        row[index] = value / length
      })
    }
    windows.push(rows)
  }
  if (readings.size > 500) readings.clear()
  const reading = { tokens, windows }
  readings.set(text, reading)
  return reading
}

export const score = async (query, passage) => {
  const key = createHash("sha1")
    .update(`words\n${query}\n${passage}`)
    .digest("hex")
  const known = cache.get(key)
  if (known !== undefined) return known
  const asked = await readTokens(query)
  const { windows } = await readTokens(passage)
  const [question] = asked.windows
  const last = question.length / DIMENSIONS - 1
  let sum = 0
  let total = 0
  for (let word = 1; word < last; word++) {
    const weight = weigh(asked.tokens[word])
    if (!weight) continue
    let best = 0
    for (const rows of windows)
      for (let start = 0; start < rows.length; start += DIMENSIONS) {
        let closeness = 0
        for (let d = 0; d < DIMENSIONS; d++)
          closeness += question[word * DIMENSIONS + d] * rows[start + d]
        if (closeness > best) best = closeness
      }
    sum += best * weight
    total += weight
  }
  const value = total ? +(sum / total).toFixed(5) : 0
  remember(key, value)
  return value
}
