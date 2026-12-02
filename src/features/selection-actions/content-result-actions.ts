import {
  applyContentEditableInsert,
  applyContentEditableReplace,
  applyEditableInsert,
  applyEditableReplace,
  type EditOutcome,
  type SelectionCapture
} from "@/features/selection-actions/dom"
import { MESSAGE_KEYS } from "@/lib/constants"
import { sendRuntimeMessage } from "@/lib/retained-runtime-messages"
import { SELECTION_CONTEXT_MAX_CHARS } from "@/protocol/selection-handoff"

/** Keep the selection until the background accepts a new-chat draft handoff. */
export async function openSelectionResultInChat(
  resultText: string,
  capture: SelectionCapture | null
) {
  const result = resultText.trim()
  if (!result && !capture?.text.trim()) return false

  const parts: string[] = []
  if (capture?.text.trim()) {
    parts.push(capture.text.trim())
    if (result) parts.push("---")
  }
  if (result) parts.push(result)

  try {
    const response = await sendRuntimeMessage(
      MESSAGE_KEYS.BROWSER.ADD_SELECTION_TO_CHAT,
      {
        payload: { text: parts.join("\n\n"), destination: "new-chat" }
      }
    )
    if (response?.success !== true) return false
    window.getSelection()?.removeAllRanges()
    return true
  } catch {
    return false
  }
}

/**
 * Add the selected text to the open chat as removable context. The selection
 * is left in place: the page is not changed by being quoted, and the user may
 * add more from the same spot.
 */
export async function addSelectionToChatContext(
  capture: SelectionCapture | null
) {
  const text = capture?.text.trim().slice(0, SELECTION_CONTEXT_MAX_CHARS)
  if (!text) return false

  try {
    const response = await sendRuntimeMessage(
      MESSAGE_KEYS.BROWSER.ADD_SELECTION_TO_CHAT,
      { payload: { text, destination: "context" } }
    )
    return response?.success === true
  } catch {
    return false
  }
}

export async function copySelectionResult(resultText: string) {
  const text = resultText.trim()
  if (!text) return false

  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Pages can deny clipboard access (permissions policy, lost focus).
    return false
  }
}

/**
 * Write the result over the captured selection, re-checking first that the
 * captured text is still there. Callers keep `undo` to offer one step back.
 */
export function replaceCapturedSelection(
  capture: SelectionCapture | null,
  resultText: string
): EditOutcome {
  const text = resultText.trim()
  if (!capture || !text) return { applied: false, reason: "unsupported" }

  if (capture.editableTarget) {
    return applyEditableReplace(
      capture.editableTarget,
      text,
      capture.selectionStart,
      capture.selectionEnd,
      capture.text
    )
  }

  if (capture.range && capture.contentEditableRoot) {
    return applyContentEditableReplace(
      capture.range,
      capture.contentEditableRoot,
      text,
      capture.text
    )
  }

  return { applied: false, reason: "unsupported" }
}

export function insertBelowCapturedSelection(
  capture: SelectionCapture | null,
  resultText: string
): EditOutcome {
  const text = resultText.trim()
  if (!capture || !text) return { applied: false, reason: "unsupported" }

  if (capture.editableTarget) {
    return applyEditableInsert(
      capture.editableTarget,
      text,
      capture.selectionEnd,
      capture.text,
      capture.selectionStart
    )
  }

  if (capture.range && capture.contentEditableRoot) {
    return applyContentEditableInsert(
      capture.range,
      capture.contentEditableRoot,
      text,
      capture.text
    )
  }

  return { applied: false, reason: "unsupported" }
}

/**
 * Ask the background to switch selection actions off, for this site or
 * everywhere. The background derives the site from the sender, not from here.
 */
export async function turnOffSelectionActions(scope: "site" | "everywhere") {
  try {
    const response = await sendRuntimeMessage(
      MESSAGE_KEYS.BROWSER.SET_SELECTION_ACTIONS_OFF,
      { payload: { scope } }
    )
    return response?.success === true
  } catch {
    return false
  }
}
