/**
 * The bundled embedding model in Node: the same file, tokenizer, windows and
 * pooling as `src/lib/embeddings/native/worker.mjs`. Results are cached on disk,
 * so versions that cut the same passages share the work.
 */
import { createHash } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync
} from "node:fs"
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

let loading
const load = async () => {
  if (!existsSync(path.join(model, "onnx/model_quantized.onnx")))
    throw new Error("Run `pnpm generate:resources` first.")
  ort.env.wasm.numThreads = 1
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

const embedWindow = async (session, ids) => {
  const tensor = (values) =>
    new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length])
  const feeds = {
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1))
  }
  if (session.inputNames.includes("token_type_ids"))
    feeds.token_type_ids = tensor(ids.map(() => 0))
  const { data } = (await session.run(feeds)).last_hidden_state
  const sum = Array.from({ length: DIMENSIONS }, () => 0)
  for (let at = 0; at < data.length; at++) sum[at % DIMENSIONS] += data[at]
  return unit(sum)
}

export const embed = async (text) => {
  const key = createHash("sha1").update(text).digest("hex")
  const known = cache.get(key)
  if (known) return known
  loading ??= load()
  const { tokenizer, session } = await loading
  const { ids } = tokenizer.encode(text, { add_special_tokens: true })
  const tokens = ids.slice(1, -1)
  const sum = Array.from({ length: DIMENSIONS }, () => 0)
  for (let at = 0; at < Math.max(1, tokens.length); at += WINDOW) {
    const window = tokens.slice(at, at + WINDOW)
    const row = await embedWindow(session, [ids[0], ...window, ids.at(-1)])
    row.forEach((value, index) => {
      sum[index] += value * Math.max(1, window.length)
    })
  }
  const vector = unit(sum)
  cache.set(key, vector)
  appendFileSync(
    own,
    `${JSON.stringify([key, vector.map((value) => +value.toFixed(6))])}\n`
  )
  return vector
}
