import {
  languageDisplayName,
  resolveTranslationTarget
} from "@/application/selection-actions/translation-language"
import { isEmbeddingModel } from "@/features/model/lib/model-utils"
import { setSelectionLanguage } from "@/i18n/selection-config"
import { browser } from "@/lib/browser-api"
import { MESSAGE_KEYS, STORAGE_KEYS } from "@/lib/constants"
import { sendRuntimeMessage } from "@/lib/retained-runtime-messages"
import { CONTENT_SETTINGS } from "@/lib/storage/content-settings"
import { SELECTION_ACTION_SETTINGS } from "@/lib/storage/selection-action-settings"
import { readSetting, readStoredSetting } from "@/lib/storage/setting-access"
import type { ProviderModel } from "@/types"

/** Apply only the newest completed async refresh; older reads become no-ops. */
export const createLatestSelectionConfigRefresh = <T>(
  load: () => Promise<T>,
  apply: (value: T) => void
) => {
  let generation = 0
  return {
    run: async (): Promise<void> => {
      const current = ++generation
      const value = await load()
      if (current === generation) apply(value)
    },
    invalidate: () => {
      generation++
    }
  }
}

export async function syncSelectionLanguage() {
  const stored = await readSetting(SELECTION_ACTION_SETTINGS.LANGUAGE)
  const browserLanguage =
    chrome.i18n?.getUILanguage?.() ?? globalThis.navigator?.language
  try {
    await setSelectionLanguage(stored ?? browserLanguage)
  } catch {
    // Selection actions must still mount if i18next itself fails unexpectedly.
    // The readiness handshake protects injection; untranslated keys are safer
    // than disabling the feature for the rest of the frame lifetime.
  }
}

/**
 * The language "Translate" writes, named in the interface language for the
 * tooltip ("Japanese", "日本語"). Matches what the background resolves.
 */
export async function loadTranslationLanguageLabel(): Promise<string> {
  const stored = await readStoredSetting(SELECTION_ACTION_SETTINGS.LANGUAGE)
  const browserLanguage =
    chrome.i18n?.getUILanguage?.() ?? globalThis.navigator?.language
  const target = resolveTranslationTarget(stored, browserLanguage)
  return languageDisplayName(target.code, stored ?? browserLanguage)
}

export async function loadSelectionConfig() {
  return readSetting(CONTENT_SETTINGS.CONTENT_EXTRACTION_CONFIG)
}

/** Preserve a local panel choice before falling back to the stored model reference. */
export async function loadSelectedPanelModel(
  currentModel: string,
  currentProviderId?: string
): Promise<{
  model: string
  providerId?: string
}> {
  if (currentModel)
    return { model: currentModel, providerId: currentProviderId }

  const ref = await readSetting(SELECTION_ACTION_SETTINGS.SELECTED_MODEL_REF)
  const fallback = await readSetting(SELECTION_ACTION_SETTINGS.SELECTED_MODEL)

  if (ref) {
    return { model: ref.modelId, providerId: ref.providerId }
  }

  if (fallback) {
    return { model: fallback }
  }

  return { model: "" }
}

export async function loadAvailablePanelModels(): Promise<
  ProviderModel[] | null
> {
  const resp = await sendRuntimeMessage(MESSAGE_KEYS.PROVIDER.GET_MODELS)

  if (!resp?.success || !resp.data?.models) {
    return null
  }

  const all = resp.data.models
  return all.filter(
    (m) => !isEmbeddingModel(m.model, m.details?.families ?? [])
  )
}

/**
 * The theme preference is written by the zustand persist store through
 * @plasmohq/storage, so the raw chrome.storage value is JSON-encoded twice
 * and shaped like {"state":{"theme":"dark"},"version":0}. Unwrap defensively;
 * a bare legacy "dark"/"light" string is also accepted.
 */
function parseStoredTheme(raw: unknown): string | null {
  let value: unknown = raw
  for (let depth = 0; typeof value === "string" && depth < 2; depth += 1) {
    try {
      value = JSON.parse(value)
    } catch {
      break
    }
  }
  if (typeof value === "string") return value
  if (value && typeof value === "object") {
    const theme = (value as { state?: { theme?: unknown } }).state?.theme
    return typeof theme === "string" ? theme : null
  }
  return null
}

export async function applyStoredTheme(container: HTMLElement) {
  const result = await browser.storage.sync.get(STORAGE_KEYS.THEME.PREFERENCE)
  const pref =
    parseStoredTheme(result[STORAGE_KEYS.THEME.PREFERENCE]) ?? "system"
  const isDark =
    pref === "dark"
      ? true
      : pref === "light"
        ? false
        : window.matchMedia("(prefers-color-scheme: dark)").matches
  container.classList.toggle("dark", isDark)
}

/**
 * Re-run `onChange` when the OS colour scheme flips, so a "system" theme
 * preference follows it without a page reload. Returns the unsubscribe.
 */
export function watchSystemTheme(onChange: () => void): () => void {
  const query = window.matchMedia?.("(prefers-color-scheme: dark)")
  if (!query) return () => {}
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}
