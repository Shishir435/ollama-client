import type { ToolDefinition } from "../types"

type Properties = NonNullable<ToolDefinition["parameters"]["properties"]>

/**
 * The switches every tab-reading tool shares. They are sent once per tool with
 * every message, so each says only what the model needs to choose it.
 */
export const forceOption: Properties = {
  force: {
    type: "boolean",
    description:
      "Read again instead of using a cached copy, for a refresh or the latest content."
  }
}

export const includeLinksOption: Properties = {
  includeLinks: {
    type: "boolean",
    description:
      "Add link addresses, for a question about a link or where it leads."
  }
}

export const excludeFramesOption: Properties = {
  excludeEmbeddedFrames: {
    type: "boolean",
    description: "Leave out embedded frames, only when the user asks for that."
  }
}
