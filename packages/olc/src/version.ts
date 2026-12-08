import manifest from "../../../package.json" with { type: "json" }

/** Both builds embed the version so they can run outside the workspace. */
export const OLC_VERSION = manifest.version
