import type { SavedSelectionPrompt } from "@/application/selection-actions/saved-prompts"
import type {
  SelectionActionId,
  SelectionOverlayMode,
  SelectionPanelState
} from "./types"

export interface SelectionOverlayState {
  mode: SelectionOverlayMode
  panelState: SelectionPanelState
  currentAction: SelectionActionId
  resultText: string
  /** Last completed result, independent of the input used to regenerate a refinement. */
  completedResult: string
  errorText: string
  /** Translation key for a failure the overlay words itself; wins over `errorText`. */
  errorKey: string
  isThinking: boolean
  thinkingText: string
  isPinned: boolean
  customInstruction: string
  /** The library prompt being run; the action is then `custom`. */
  savedPrompt: SavedSelectionPrompt | null
  refinement: { previousResult: string; instruction: string } | null
}

export type SelectionOverlayEvent =
  | {
      type: "action.open"
      actionId: SelectionActionId
      savedPrompt?: SavedSelectionPrompt
    }
  | { type: "stream.start" }
  | {
      type: "stream.chunk"
      visibleDelta: string
      thinkingDelta: string
      isThinking: boolean
    }
  | { type: "stream.done" }
  | { type: "stream.error"; message: string; messageKey?: string }
  | { type: "panel.cancel" }
  | { type: "toolbar.back" }
  | { type: "pin.toggle" }
  | { type: "pin.enable" }
  | { type: "custom.set"; value: string }
  | { type: "refinement.start"; instruction: string }

const emptyRunState = {
  resultText: "",
  errorText: "",
  errorKey: "",
  isThinking: false,
  thinkingText: ""
}

export const createSelectionOverlayState = (
  currentAction: SelectionActionId = "summarize"
): SelectionOverlayState => ({
  mode: "toolbar",
  panelState: "idle",
  currentAction,
  completedResult: "",
  ...emptyRunState,
  isPinned: false,
  customInstruction: "",
  savedPrompt: null,
  refinement: null
})

/** Keep completed output available through retries, cancellations and failed refinements. */
export function reduceSelectionOverlayState(
  state: SelectionOverlayState,
  event: SelectionOverlayEvent
): SelectionOverlayState {
  switch (event.type) {
    case "action.open":
      return {
        ...state,
        mode: "panel",
        panelState: "open",
        currentAction: event.actionId,
        savedPrompt: event.savedPrompt ?? null,
        refinement: null,
        completedResult: "",
        ...emptyRunState
      }
    case "stream.start":
      return {
        ...state,
        mode: "panel",
        panelState: "streaming",
        ...emptyRunState
      }
    case "stream.chunk":
      return {
        ...state,
        resultText: state.resultText + event.visibleDelta,
        thinkingText: state.thinkingText + event.thinkingDelta,
        isThinking: event.isThinking
      }
    case "stream.done":
      return {
        ...state,
        panelState: "done",
        completedResult: state.resultText,
        isThinking: false
      }
    case "stream.error":
      return {
        ...state,
        panelState: "error",
        errorText: event.message,
        errorKey: event.messageKey ?? "",
        resultText: state.completedResult || state.resultText,
        isThinking: false
      }
    case "panel.cancel":
      return {
        ...state,
        ...emptyRunState,
        panelState: state.completedResult ? "done" : "open",
        resultText: state.completedResult
      }
    case "toolbar.back":
      return {
        ...createSelectionOverlayState(state.currentAction)
      }
    case "pin.toggle":
      return {
        ...state,
        isPinned: !state.isPinned
      }
    case "pin.enable":
      return {
        ...state,
        isPinned: true
      }
    case "custom.set":
      return {
        ...state,
        customInstruction: event.value
      }
    case "refinement.start":
      if (
        state.panelState !== "done" ||
        !state.resultText.trim() ||
        !event.instruction.trim()
      )
        return state
      return {
        ...state,
        refinement: {
          previousResult: state.resultText,
          instruction: event.instruction.trim()
        }
      }
  }
}
