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
      "Read the page again instead of using a cached copy, when the user asks for a refresh or the latest content."
  }
}

export const includeLinksOption: Properties = {
  includeLinks: {
    type: "boolean",
    description:
      "Add link addresses, when the user asks for a link, a URL or where something leads."
  }
}

export const excludeFramesOption: Properties = {
  excludeEmbeddedFrames: {
    type: "boolean",
    description:
      "Leave out embedded frames, only when the user asks you not to read embedded, third-party or external content."
  }
}
