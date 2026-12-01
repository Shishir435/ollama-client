import { readChatContextSwitch } from "@/application/context/chat-context-switches"
import {
  supportsSessions,
  supportsSyncedSessions,
  supportsTabGroups
} from "@/lib/browser-api"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { PAGE_ACCESS_TOOL_NAMES } from "../tool-families"
import type {
  ToolContext,
  ToolDefinition,
  ToolResult,
  ToolSource
} from "../types"
import {
  recentHistoryDefinition,
  runRecentHistory,
  runSearchBookmarks,
  searchBookmarksDefinition
} from "./browser-knowledge-tools"
import {
  listRecentlyClosedDefinition,
  listSyncedSessionsDefinition,
  restoreSessionDefinition,
  runListRecentlyClosed,
  runListSyncedSessions,
  runRestoreSession
} from "./browser-session-tools"
import {
  browserTaskAvailable,
  browserTaskDefinition,
  runBrowserTask
} from "./browser-task-tool"
import {
  captureScreenshotDefinition,
  runCaptureScreenshot
} from "./capture-screenshot-tool"
import { currentTabDefinition, runCurrentTab } from "./current-tab-tool"
import { fileSearchDefinition, runFileSearch } from "./file-search-tool"
import { listTabsDefinition, runListTabs } from "./list-tabs-tool"
import { ragSearchDefinition, runRagSearch } from "./rag-search-tool"
import { readTabDefinition, runReadTab } from "./read-tab-tool"
import { runSaveArtifact, saveArtifactDefinition } from "./save-artifact-tool"
import {
  cancelReminderDefinition,
  listRemindersDefinition,
  runCancelReminder,
  runListReminders,
  runScheduleReminder,
  scheduleReminderDefinition
} from "./schedule-reminder-tool"
import {
  listTabGroupsDefinition,
  readTabGroupDefinition,
  runListTabGroups,
  runReadTabGroup
} from "./tab-group-tools"

interface InternalTool {
  definition: ToolDefinition
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>
}

/**
 * Built-in tools that run inside the extension. Add a tool by appending to this
 * list — the registry, adapters, loop, and trace UI need no change.
 */
const INTERNAL_TOOLS: InternalTool[] = [
  { definition: ragSearchDefinition, run: runRagSearch },
  { definition: fileSearchDefinition, run: runFileSearch },
  { definition: currentTabDefinition, run: runCurrentTab },
  { definition: listTabsDefinition, run: runListTabs },
  { definition: readTabDefinition, run: runReadTab },
  { definition: listTabGroupsDefinition, run: runListTabGroups },
  { definition: readTabGroupDefinition, run: runReadTabGroup },
  { definition: recentHistoryDefinition, run: runRecentHistory },
  { definition: searchBookmarksDefinition, run: runSearchBookmarks },
  { definition: listRecentlyClosedDefinition, run: runListRecentlyClosed },
  { definition: restoreSessionDefinition, run: runRestoreSession },
  { definition: listSyncedSessionsDefinition, run: runListSyncedSessions },
  { definition: scheduleReminderDefinition, run: runScheduleReminder },
  { definition: listRemindersDefinition, run: runListReminders },
  { definition: cancelReminderDefinition, run: runCancelReminder },
  { definition: saveArtifactDefinition, run: runSaveArtifact },
  { definition: captureScreenshotDefinition, run: runCaptureScreenshot },
  /**
   * The build constant inline, as the side panel reads it: Firefox has no
   * Agent, so it carries neither the tool nor its description. Absent in
   * tests, where it counts as compiled in.
   */
  ...(typeof __AGENT_PREVIEW_ENABLED__ === "undefined" ||
  __AGENT_PREVIEW_ENABLED__
    ? [{ definition: browserTaskDefinition, run: runBrowserTask }]
    : [])
]

/**
 * Every built-in name, whether or not it is offered right now, so another
 * source can avoid them all. `browser_task` is listed even where the agent is
 * compiled out.
 */
export const INTERNAL_TOOL_NAMES: readonly string[] = [
  ...new Set([
    ...INTERNAL_TOOLS.map((tool) => tool.definition.name),
    browserTaskDefinition.name
  ])
]

const isToolVisible = async (tool: InternalTool): Promise<boolean> => {
  if (
    tool.definition.name === "rag_search" &&
    !(await readSetting(SETTINGS.MEMORY_ENABLED))
  )
    return false
  /**
   * Whether knowledge is on is the chat's own switch, which a listing has no
   * chat to read. The turn's retrieval policy carries it, and both the
   * exposure filter and the tools themselves refuse without it.
   */
  if (
    tool.definition.name === "list_tab_groups" ||
    tool.definition.name === "read_tab_group"
  ) {
    return supportsTabGroups()
  }
  if (
    tool.definition.name === "list_recently_closed" ||
    tool.definition.name === "restore_session"
  ) {
    return supportsSessions()
  }
  if (tool.definition.name === "list_synced_sessions") {
    return supportsSyncedSessions()
  }
  if (tool.definition.name === "browser_task") {
    return browserTaskAvailable() && (await readSetting(SETTINGS.AGENT_ENABLED))
  }
  return true
}

/**
 * The internal {@link ToolSource}. This is the first source; each future MCP
 * server registers as a sibling source with the same interface.
 */
export const createInternalToolSource = (): ToolSource => {
  const byName = new Map(
    INTERNAL_TOOLS.map((tool) => [tool.definition.name, tool])
  )
  return {
    id: "internal",
    /** `browser_task` follows the agent opt-in, which the user can flip at any time. */
    volatile: true,
    listTools: async () => {
      const visible = await Promise.all(
        INTERNAL_TOOLS.map(async (tool) => ({
          tool,
          visible: await isToolVisible(tool)
        }))
      )
      return visible
        .filter((entry) => entry.visible)
        .map((entry) => entry.tool.definition)
    },
    callTool: async (name, args, ctx) => {
      const tool = byName.get(name)
      /**
       * A tool that was not offered is not callable either: a model can name
       * `browser_task` from memory or from page text while the agent is off,
       * and listing it hidden only means something if calling it is refused.
       */
      if (!tool || !(await isToolVisible(tool))) {
        return { content: `Unknown internal tool: ${name}`, isError: true }
      }
      if (
        PAGE_ACCESS_TOOL_NAMES.has(name) &&
        !(await readChatContextSwitch(ctx?.sessionId, "tabs"))
      ) {
        return {
          content: "Page access is switched off for this chat.",
          isError: true
        }
      }
      return tool.run(args, ctx)
    }
  }
}
