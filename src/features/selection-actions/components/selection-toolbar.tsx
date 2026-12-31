import {
  GripHorizontal,
  MessageSquare,
  MessageSquarePlus,
  X
} from "lucide-react"
import type { PointerEvent as ReactPointerEvent } from "react"
import { useTranslation } from "react-i18next"
import {
  type ActionConfig,
  ActionGroup,
  commandToActionConfig,
  TooltipActionButton
} from "@/components/actions"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  selectionActionCommand,
  selectionActionOptionLabel
} from "../action-commands"
import { SELECTION_ACTIONS } from "../actions"
import { useSelectionOverlay } from "../selection-overlay-context"
import { DragHandle } from "./drag-handle"
import { SavedPromptOptions, useRunPicked } from "./saved-prompt-options"

/**
 * Pressing a toolbar button must not move focus or collapse the page
 * selection the action is about to read, so pointerdown is swallowed. The
 * action itself runs on click, which Enter and Space also produce.
 */
const keepPageSelection = (event: ReactPointerEvent<HTMLElement>) => {
  event.preventDefault()
  event.stopPropagation()
}

const TURN_OFF_SITE = "turn-off:site"
const TURN_OFF_EVERYWHERE = "turn-off:everywhere"

/** Offer quick selection actions and a native picker for enabled overflow actions. */
export function SelectionToolbar() {
  const { t } = useTranslation()
  const {
    currentAction,
    enabledActionIds,
    isOpeningChat,
    notice,
    savedPrompts,
    tooltipContainer,
    translationLanguage,
    actions: overlayActions
  } = useSelectionOverlay()
  const runPicked = useRunPicked()

  const actions = SELECTION_ACTIONS.filter((a) =>
    enabledActionIds.includes(a.id)
  )
  const orderedActions = (placement: "quick" | "more") =>
    actions.filter(
      (action) => selectionActionCommand(action.id).placement === placement
    )
  const quickActions = orderedActions("quick")
  const moreActions = orderedActions("more")
  const hasMore = moreActions.length > 0 || !!savedPrompts?.length
  const quickActionConfigs: ActionConfig[] = quickActions.map((action) =>
    commandToActionConfig({
      command: selectionActionCommand(action.id),
      t,
      labelKey: selectionActionCommand(action.id).shortLabelKey,
      variant: action.id === currentAction ? "default" : "ghost",
      size: "icon",
      onPointerDown: keepPageSelection,
      onClick: () => overlayActions.runAction(action.id),
      showLabel: true,
      labelClassName: "sa-label"
    })
  )
  const toolbarActionConfigs: ActionConfig[] = [
    {
      key: "add-to-chat",
      label: t("selection_button.panel.add_to_chat"),
      onPointerDown: keepPageSelection,
      onClick: () => overlayActions.addToChat(),
      icon: MessageSquarePlus,
      showLabel: true,
      labelClassName: "sa-label"
    },
    {
      key: "open-chat",
      disabled: isOpeningChat,
      label: t("selection_button.panel.open_chat"),
      onPointerDown: keepPageSelection,
      onClick: () => overlayActions.openChat(),
      icon: MessageSquare,
      showLabel: true,
      labelClassName: "sa-label"
    },
    {
      key: "close",
      label: t("selection_button.panel.close"),
      onPointerDown: keepPageSelection,
      onClick: () => overlayActions.close(),
      icon: X
    }
  ]

  return (
    <TooltipProvider>
      <div
        className="sa-toolbar"
        role="toolbar"
        aria-keyshortcuts="Alt+Shift+Period"
        aria-label={t("selection_button.panel.toolbar_label")}>
        <div className="sa-toolbar-strip">
          <TooltipActionButton
            trigger={
              <DragHandle
                className="sa-drag-handle sa-toolbar-drag"
                label={t("selection_button.panel.drag_toolbar")}
              />
            }
            icon={GripHorizontal}
            label={t("selection_button.panel.drag_toolbar")}
            tooltipContainer={tooltipContainer}
          />

          <ActionGroup
            actions={quickActionConfigs}
            tooltipContainer={tooltipContainer}
            wrap={false}
          />

          <select
            className="sa-model-inline sa-more-select"
            aria-label={t(
              hasMore
                ? "selection_button.panel.more"
                : "selection_button.panel.turn_off_group"
            )}
            value=""
            onChange={(event) => {
              const value = event.target.value
              if (value === TURN_OFF_SITE) overlayActions.turnOff("site")
              else if (value === TURN_OFF_EVERYWHERE)
                overlayActions.turnOff("everywhere")
              else runPicked(value)
            }}>
            <option value="" disabled>
              {t(
                hasMore
                  ? "selection_button.panel.more"
                  : "selection_button.panel.turn_off_group"
              )}
            </option>
            {moreActions.map((action) => (
              <option key={action.id} value={action.id}>
                {selectionActionOptionLabel(t, action.id, translationLanguage)}
              </option>
            ))}
            <SavedPromptOptions />
            <optgroup label={t("selection_button.panel.turn_off_group")}>
              <option value={TURN_OFF_SITE}>
                {t("selection_button.panel.turn_off_site")}
              </option>
              <option value={TURN_OFF_EVERYWHERE}>
                {t("selection_button.panel.turn_off_everywhere")}
              </option>
            </optgroup>
          </select>

          <ActionGroup
            actions={toolbarActionConfigs}
            tooltipContainer={tooltipContainer}
            wrap={false}
          />
        </div>
        {(notice === "open_chat_failed" ||
          notice === "add_to_chat_failed" ||
          notice === "turn_off_failed") && (
          <p className="sa-notice sa-error" role="alert">
            {t(`selection_button.panel.${notice}`)}
          </p>
        )}
        {(notice === "added_to_chat" ||
          notice === "turned_off_site" ||
          notice === "turned_off_everywhere") && (
          <output className="sa-notice">
            {t(`selection_button.panel.${notice}`)}
          </output>
        )}
      </div>
    </TooltipProvider>
  )
}
