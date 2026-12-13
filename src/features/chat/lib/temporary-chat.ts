import {
  resolveExcludedUrlPatterns,
  urlMatchesAny
} from "@/contents/url-filter"
import { browser } from "@/lib/browser-api"
import { isContentScriptReadableUrl } from "@/lib/browser-tab-access"
import { getActivePerSiteProfile } from "@/lib/per-site-profiles"
import { packProviderRequest } from "@/lib/prompt-budget"
import {
  configuredEndpoint,
  providerEndpointScope
} from "@/lib/providers/base-url"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { isOllamaCloudModel } from "@/lib/providers/provider-errors"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import type { ProviderConfig } from "@/lib/providers/types"
import { getStoredModelConfigFor } from "@/lib/repositories/model-configs"
import { TAB_ACCESS_SETTING } from "@/lib/storage/content-policy-settings"
import { readSetting } from "@/lib/storage/setting-access"
import type { ChatMessage, SelectedModelRef } from "@/types"

export const acceptsLocalPages = (
  provider: Pick<ProviderConfig, "id" | "baseUrl">,
  model: string
) =>
  providerEndpointScope(provider) === "loopback" &&
  !isOllamaCloudModel(model) &&
  !/(?:-cloud|:cloud)(?::|$)/i.test(model.trim())

export class LocalPageError extends Error {}

async function checkPage(url: string) {
  if (
    !isContentScriptReadableUrl(url) ||
    !/^https?:/.test(url) ||
    !(await readSetting(TAB_ACCESS_SETTING)) ||
    (await getActivePerSiteProfile(url))?.tabContext === "never" ||
    urlMatchesAny(url, await resolveExcludedUrlPatterns())
  )
    throw new LocalPageError()
}

/** A user-initiated read with no extraction cache, vectors, or saved handoff. */
export async function readTemporaryPage() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  if (!tab?.url || tab.id === undefined || tab.incognito)
    throw new LocalPageError()
  await checkPage(tab.url)
  const [capture] = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => ({
      url: location.href,
      text:
        window.getSelection()?.toString().trim() ||
        document.body.innerText.trim()
    })
  })
  const result = capture?.result as { url: string; text: string } | undefined
  if (!result?.text || result.url !== tab.url) throw new LocalPageError()
  return { url: tab.url, title: tab.title || tab.url, text: result.text }
}

/** Send directly to a single chosen provider. No turn ledger, memory,
 * connectors, automatic page context, remote markdown or saved messages. */
export async function streamTemporary(
  ref: SelectedModelRef & { baseUrl: string },
  messages: ChatMessage[],
  pages: string[],
  signal: AbortSignal,
  onText: (delta: string) => void
) {
  const provider = await ProviderFactory.getProviderForModel(
    ref.modelId,
    ref.providerId
  )
  assertProviderEnabled(provider, ref.modelId)
  if (
    provider.config.id !== ref.providerId ||
    configuredEndpoint(provider.config) !==
      configuredEndpoint({ id: ref.providerId, baseUrl: ref.baseUrl })
  )
    throw new Error("Provider changed")
  if (pages.length) {
    if (!acceptsLocalPages(provider.config, ref.modelId))
      throw new LocalPageError()
    for (const url of new Set(pages)) await checkPage(url)
  }
  const config = await getStoredModelConfigFor(ref.modelId, ref.providerId)
  const limit = await resolveProviderNumCtx(
    provider,
    ref.modelId,
    config?.num_ctx,
    { signal }
  )
  signal.throwIfAborted()
  const request = packProviderRequest(
    provider,
    {
      model: ref.modelId,
      messages,
      num_ctx: limit,
      num_predict: config?.num_predict
    },
    limit
  )
  let failed = false
  await provider.streamChat(
    request,
    (chunk) => {
      if (chunk.error) failed = true
      if (!failed && !signal.aborted && chunk.delta) onText(chunk.delta)
    },
    signal
  )
  if (failed) throw new Error("Temporary response failed")
}
