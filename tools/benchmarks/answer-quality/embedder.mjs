/**
 * The bundled models in Node: the same files, tokenizer, windows and pooling as
 * `src/lib/embeddings/native/worker.mjs`. Results are cached on disk, so
 * versions that cut the same passages share the work.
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

const loading = new Map()
const load = async (name) => {
  if (!existsSync(path.join(model, `onnx/${name}.onnx`)))
    throw new Error("Run `pnpm generate:resources` first.")
  /** Several versions are measured at once. */
  ort.env.wasm.numThreads = Math.max(1, Math.floor(availableParallelism() / 4))
  return {
    tokenizer: new Tokenizer(
      read("tokenizer.json"),
      read("tokenizer_config.json")
    ),
    session: await ort.InferenceSession.create(
      readFileSync(path.join(model, `onnx/${name}.onnx`)),
      { executionProviders: ["wasm"], graphOptimizationLevel: "all" }
    )
  }
}

const loadOnce = (name) => {
  if (!loading.has(name)) loading.set(name, load(name))
  return loading.get(name)
}

const infer = (session, ids, types) => {
  const tensor = (values) =>
    new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length])
  const feeds = {
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1))
  }
  if (session.inputNames.includes("token_type_ids"))
    feeds.token_type_ids = tensor(types)
  return session.run(feeds)
}

const embedWindow = async (session, ids) => {
  const { data } = (
    await infer(
      session,
      ids,
      ids.map(() => 0)
    )
  ).last_hidden_state
  const sum = Array.from({ length: DIMENSIONS }, () => 0)
  for (let at = 0; at < data.length; at++) sum[at % DIMENSIONS] += data[at]
  return unit(sum)
}

const remember = (key, value) => {
  cache.set(key, value)
  appendFileSync(own, `${JSON.stringify([key, value])}\n`)
}

export const embed = async (text) => {
  const key = createHash("sha1").update(text).digest("hex")
  const known = cache.get(key)
  if (known) return known
  const { tokenizer, session } = await loadOnce("model_quantized")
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
  remember(
    key,
    vector.map((value) => +value.toFixed(6))
  )
  return vector
}

const PAIR_TOKENS = 512
const QUESTION_TOKENS = 128

/** How well a passage answers a question, as the bundled reranker sees it. */
export const score = async (query, passage) => {
  const key = createHash("sha1")
    .update(`rank\n${query}\n${passage}`)
    .digest("hex")
  const known = cache.get(key)
  if (known !== undefined) return known
  const { tokenizer, session } = await loadOnce("reranker_quantized")
  const ids = (text) => tokenizer.encode(text, { add_special_tokens: true }).ids
  const [start, ...rest] = ids(query)
  const end = rest.pop()
  const first = [start, ...rest.slice(0, QUESTION_TOKENS), end]
  const second = ids(passage)
    .slice(1, -1)
    .slice(0, PAIR_TOKENS - first.length - 1)
  const { logits } = await infer(
    session,
    [...first, ...second, end],
    [...first.map(() => 0), ...second.map(() => 1), 1]
  )
  const value = +logits.data[0].toFixed(4)
  remember(key, value)
  return value
}
