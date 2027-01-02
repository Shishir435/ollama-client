import { REWORDING_SELECTION_ACTION_IDS } from "@/application/selection-actions/actions"
import { buildSelectionActionPrompt } from "@/application/selection-actions/prompt-builder"
import {
  fillSavedPrompt,
  worksOnSelection
} from "@/application/selection-actions/saved-prompts"
import { resolveTranslationTarget } from "@/application/selection-actions/translation-language"
import type {
  SelectionActionMessage,
  SelectionActionRequest
} from "@/application/selection-actions/types"
import { setAbortController } from "@/background/lib/abort-controller-registry"
import { normalizeError } from "@/background/lib/error-handler"
import { resolveContextLengthHint } from "@/background/lib/resolve-model-tools"
import { safePostChatStreamEvent } from "@/background/lib/runtime-delivery"
import { browser } from "@/lib/browser-api"
import { MESSAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { requestSeed, resolveModelConfig } from "@/lib/model-config-utils"
import { isNeverReadUrl } from "@/lib/per-site-profiles"
import { resolveProviderNumCtx } from "@/lib/providers/effective-context"
import { ProviderFactory } from "@/lib/providers/factory"
import { assertProviderEnabled } from "@/lib/providers/provider-policy"
import { ProviderId } from "@/lib/providers/types"
import { getStoredModelConfigFor } from "@/lib/repositories/model-configs"
import { listPromptTexts } from "@/lib/repositories/selection-prompts"
import { SELECTION_ACTION_SETTINGS } from "@/lib/storage/selection-action-settings"
import { readSetting, readStoredSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import type { ChromePort, PortStatusFunction } from "@/types"

/** The language "Translate" writes: the interface language, else the browser's. */
const readTranslationLanguageName = async (): Promise<string> => {
  const stored = await readStoredSetting(SELECTION_ACTION_SETTINGS.LANGUAGE)
  let browserLanguage: string | undefined
  try {
    browserLanguage = browser.i18n?.getUILanguage?.()
  } catch {
    browserLanguage = undefined
  }
  return resolveTranslationTarget(stored, browserLanguage).name
}

const readSavedPrompt = async ({
  savedPromptId,
  selection
}: SelectionActionRequest) => {
  if (!savedPromptId) return undefined
  const saved = (await listPromptTexts()).find(
    (template) => template.id === savedPromptId && worksOnSelection(template)
  )
  return (
    saved && {
      text: fillSavedPrompt(saved, selection.selectedText),
      systemPrompt: saved.systemPrompt
    }
  )
}

export const handleSelectionAction = async (
  msg: SelectionActionMessage,
  port: ChromePort,
  isPortClosed: PortStatusFunction,
  sourceUrls: (string | undefined)[] = []
) => {
  const selectedRef = await readSetting(SETTINGS.SELECTED_MODEL_REF)
  const fallbackModel = await readSetting(SETTINGS.SELECTED_MODEL)

  const model =
    msg.payload.model || (selectedRef ? selectedRef.modelId : fallbackModel)
  const providerId =
    msg.payload.providerId || (selectedRef ? selectedRef.providerId : undefined)

  if (!model) {
    safePostChatStreamEvent(port, {
      version: 1,
      type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_ERROR,
      failure: {
        status: 400,
        message: "No model selected for the selection action",
        kind: "validation",
        phase: "configuration",
        recoveryAction: "choose-model",
        messageKey: "selection_button.panel.no_model"
      }
    })
    return
  }

  const ac = new AbortController()
  // Scope key is per-connection; port.name is a shared constant that would
  // collide when two windows run selection actions concurrently.
  const abortKey = port.abortScopeKey ?? port.name
  setAbortController(abortKey, ac)

  try {
    for (const url of new Set(sourceUrls))
      if (url && (await isNeverReadUrl(url)))
        throw new Error("Site access is restricted")
    const savedPrompt = await readSavedPrompt(msg.payload)
    if (msg.payload.savedPromptId && !savedPrompt) {
      safePostChatStreamEvent(port, {
        version: 1,
        type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_ERROR,
        failure: {
          status: 404,
          message: "The saved prompt no longer exists",
          kind: "validation",
          phase: "configuration",
          messageKey: "selection_button.panel.prompt_gone"
        }
      })
      return
    }
    const storedModelConfig = await getStoredModelConfigFor(model, providerId)
    const modelParams = resolveModelConfig(storedModelConfig)
    const provider = await ProviderFactory.getProviderForModel(
      model,
      providerId
    )
    assertProviderEnabled(provider, model)
    // Use the user's explicitly configured system prompt, not the
    // default-merged one. DEFAULT_MODEL_CONFIG.system ("...format with
    // markdown...") conflicts with the selection action's "Return plain text
    // only" instruction, so only forward a system prompt the user actually set.
    const configuredSystemPrompt =
      storedModelConfig?.system?.trim() || undefined
    const prompt = buildSelectionActionPrompt(
      msg.payload,
      configuredSystemPrompt,
      {
        savedPrompt,
        ...(msg.payload.actionId === "translate-english" && {
          targetLanguage: await readTranslationLanguageName()
        })
      }
    )

    /** A level the user chose for this model stays. */
    const chosenEffort = modelParams.reasoning_effort
    const skipsThinking =
      provider.id === ProviderId.OLLAMA &&
      (!chosenEffort || chosenEffort === "auto") &&
      REWORDING_SELECTION_ACTION_IDS.includes(msg.payload.actionId)

    await provider.streamChat(
      {
        model,
        messages: prompt.messages,
        temperature: modelParams.temperature,
        top_p: modelParams.top_p,
        top_k: modelParams.top_k,
        repeat_penalty: modelParams.repeat_penalty,
        repeat_last_n: modelParams.repeat_last_n,
        seed: requestSeed(modelParams.seed),
        num_ctx: await resolveProviderNumCtx(
          provider,
          model,
          modelParams.num_ctx,
          {
            signal: ac.signal,
            hint: await resolveContextLengthHint(model, providerId, ac.signal)
          }
        ),
        num_predict: modelParams.num_predict,
        min_p: modelParams.min_p,
        stop: modelParams.stop,
        num_thread: modelParams.num_thread,
        num_gpu: modelParams.num_gpu,
        num_batch: modelParams.num_batch,
        keep_alive: modelParams.keep_alive,
        reasoningEffort: skipsThinking ? "none" : chosenEffort
      },
      (chunk) => {
        if (isPortClosed()) return
        if (chunk.error) {
          safePostChatStreamEvent(port, {
            version: 1,
            type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_ERROR,
            failure: chunk.error
          })
          return
        }
        if (chunk.delta || chunk.thinkingDelta) {
          safePostChatStreamEvent(port, {
            version: 1,
            type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_CHUNK,
            payload: {
              delta: chunk.delta ?? "",
              thinkingDelta: chunk.thinkingDelta ?? ""
            }
          })
        }
        if (chunk.done) {
          safePostChatStreamEvent(port, {
            version: 1,
            type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_DONE
          })
        }
      },
      ac.signal
    )
  } catch (error) {
    logger.error("Selection action failed", "handleSelectionAction", { error })
    safePostChatStreamEvent(port, {
      version: 1,
      type: MESSAGE_KEYS.BROWSER.SELECTION_ACTION_ERROR,
      failure: normalizeError(error)
    })
  } finally {
    setAbortController(abortKey, null)
  }
}
