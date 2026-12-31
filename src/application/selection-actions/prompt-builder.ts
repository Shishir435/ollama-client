import {
  getSelectionAction,
  PAGE_AWARE_SELECTION_ACTION_IDS
} from "@/application/selection-actions/actions"
import { pageUrlForSelectionAction } from "@/application/selection-actions/page-url"
import type {
  SelectionActionPrompt,
  SelectionActionRequest
} from "@/application/selection-actions/types"

const systemPrompt = (source: string) =>
  `You are a private local AI assistant running inside the user's browser. Follow the requested text operation and any configured language or tone instructions. Return only the final transformed text unless the user explicitly asks for explanation. Never claim facts that are not present in ${source}.`

/** "Cliff" in a text about share options is not a steep rock face. */
const EXPLAIN_IN_PLACE =
  "Explain in simple language what the selected text means where it stands on this page. The text around it tells you which meaning is used. Do not add facts that are in neither."

/** Bind a text operation or refinement to the original selection and configured language rules. */
export const buildSelectionActionPrompt = (
  request: SelectionActionRequest,
  modelSystemPrompt?: string,
  options: {
    /** English name of the language "Translate" writes; English when absent. */
    targetLanguage?: string
    /** A prompt from the user's library, with the selected text already in it. */
    savedPrompt?: { text: string; systemPrompt?: string }
  } = {}
): SelectionActionPrompt => {
  const action = getSelectionAction(request.actionId)
  const customInstruction =
    request.actionId === "custom" ? request.customInstruction?.trim() : ""
  const targetLanguage = options.targetLanguage?.trim() || "English"
  const surroundingText =
    request.actionId === "explain"
      ? request.selection.surroundingText?.trim()
      : undefined
  const instruction =
    customInstruction ||
    (request.actionId === "translate-english"
      ? `Translate the selected text into ${targetLanguage}. Preserve formatting meaning, names, and numbers.`
      : surroundingText
        ? EXPLAIN_IN_PLACE
        : action.instruction)
  const pageUrl = PAGE_AWARE_SELECTION_ACTION_IDS.includes(request.actionId)
    ? pageUrlForSelectionAction(request.selection.pageUrl)
    : ""
  const configuredSystemPrompt = modelSystemPrompt?.trim()
  const languageRequirement =
    request.actionId === "translate-english"
      ? `Output in ${targetLanguage}. This overrides any other language requested by the configured system prompt or custom instruction.`
      : "Follow any output language requested by the configured system prompt or custom instruction. Otherwise, use the same language as the selected text."

  return {
    messages: [
      {
        role: "system",
        content: [
          configuredSystemPrompt,
          options.savedPrompt?.systemPrompt?.trim(),
          systemPrompt(
            surroundingText
              ? "the selected text or the text around it"
              : "the selected text"
          )
        ]
          .filter(Boolean)
          .join("\n\n")
      },
      {
        role: "user",
        content:
          options.savedPrompt?.text ??
          [
            `Action: ${action.label}`,
            `Instruction: ${instruction}`,
            `Page title: ${request.selection.pageTitle || "Untitled"}`,
            ...(pageUrl ? [`Page URL: ${pageUrl}`] : []),
            "",
            "Selected text:",
            request.selection.selectedText,
            "",
            ...(surroundingText
              ? ["Text around it, for its meaning only:", surroundingText, ""]
              : []),
            "Requirements:",
            "- Keep the result focused on the selected text.",
            "- Return plain text only.",
            "- Do not mention that you are an AI.",
            surroundingText
              ? "- Do not invent facts, and do not give another meaning of the word."
              : "- Do not invent facts not present in the selected text.",
            `- ${languageRequirement}`
          ].join("\n")
      },
      ...(request.refinement
        ? [
            {
              role: "assistant" as const,
              content: request.refinement.previousResult
            },
            {
              role: "user" as const,
              content: [
                "Revise the previous result using this instruction:",
                request.refinement.instruction,
                "Return only the revised text. Preserve facts from the original selection.",
                request.actionId === "translate-english"
                  ? languageRequirement
                  : "Keep the previous result's language unless the revision instruction requests another language."
              ].join("\n\n")
            }
          ]
        : [])
    ]
  }
}
