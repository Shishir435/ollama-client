import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { gunzipSync } from "node:zlib"

/** Only build time downloads; a release always contains verified model bytes. */
const EMBEDDER =
  "Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9"
/** Same vocabulary as the embedder, so it uses that tokenizer. */
const RERANKER =
  "Xenova/ms-marco-MiniLM-L-6-v2/resolve/a09144355adeed5f58c8ed011d209bf8ee5a1fec"
const files = [
  {
    file: "onnx/model_quantized.onnx",
    source: EMBEDDER,
    expected: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1"
  },
  {
    file: "tokenizer.json",
    source: EMBEDDER,
    expected: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"
  },
  {
    file: "tokenizer_config.json",
    source: EMBEDDER,
    expected: "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3"
  },
  {
    file: "README.md",
    source: EMBEDDER,
    expected: "63ea99bf681a2e9eda4f6a537d5ed8fda95d1677111656da37e9cfd080c3af02"
  },
  {
    file: "onnx/reranker_quantized.onnx",
    source: RERANKER,
    remote: "onnx/model_quantized.onnx",
    expected: "e9d8ebf845c413e981c175bfe49a3bfa9b3dcce2a3ba54875ee5df5a58639fbe"
  }
]
/**
 * Hugging Face occasionally answers a CI download with a transient error.
 * Retry with a short backoff; the checksum still decides what is accepted.
 */
async function download(url: string, file: string) {
  const delays = [2000, 5000, 10000]
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(120000)
    }).catch((error: unknown) => error)
    if (response instanceof Response && response.ok)
      return Buffer.from(await response.arrayBuffer())
    const reason =
      response instanceof Response
        ? `HTTP ${response.status}`
        : String(response)
    if (attempt >= delays.length)
      throw new Error(
        `Could not fetch bundled embedding asset: ${file} (${reason})`
      )
    console.warn(`Retrying ${file} after ${reason}`)
    await new Promise((done) => setTimeout(done, delays[attempt]))
  }
}

export async function prepareBundledEmbeddings() {
  const directory = resolve(".cache/bundled-embeddings")
  const runtime = JSON.parse(
    await readFile(resolve("node_modules/onnxruntime-web/package.json"), "utf8")
  )
  if (runtime.version !== "1.30.0")
    throw new Error(
      "Update the pinned ONNX notices when upgrading onnxruntime-web"
    )
  const assets = files.map(({ file, source, remote = file, expected }) => ({
    file,
    expected,
    url: `https://huggingface.co/${source}/${remote}`,
    relativeDest: `assets/embeddings/model/${file}`
  }))
  const notice = gunzipSync(
    await readFile(resolve("tools/assets/onnxruntime-ThirdPartyNotices.txt.gz"))
  )
  if (
    createHash("sha256").update(notice).digest("hex") !==
    "143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3"
  )
    throw new Error("Bundled ONNX notice checksum mismatch")
  const noticePath = resolve(
    directory,
    "licenses/onnxruntime-ThirdPartyNotices.txt"
  )
  await mkdir(resolve(noticePath, ".."), { recursive: true })
  await writeFile(noticePath, notice)
  for (const { file, expected, url } of assets) {
    const destination = resolve(directory, file)
    let bytes = await readFile(destination).catch(() => undefined)
    const valid = (value: Buffer | undefined) =>
      value && createHash("sha256").update(value).digest("hex") === expected
    if (!valid(bytes)) {
      bytes = await download(url, file)
      if (!valid(bytes))
        throw new Error(`Bundled embedding checksum mismatch: ${file}`)
      await mkdir(resolve(destination, ".."), { recursive: true })
      await writeFile(destination, bytes)
    }
  }
  return [
    {
      absoluteSrc: noticePath,
      relativeDest:
        "assets/embeddings/licenses/onnxruntime-ThirdPartyNotices.txt"
    },
    ...assets.map(({ file, relativeDest }) => ({
      absoluteSrc: resolve(directory, file),
      relativeDest
    }))
  ]
}
