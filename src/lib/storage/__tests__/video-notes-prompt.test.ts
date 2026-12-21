import { expect, it } from "vitest"
import {
  readVideoNotesOverride,
  saveVideoNotesPrompt,
  VIDEO_NOTES_PROMPT_MAX
} from "../video-notes-prompt"

it("refuses a prompt that a backup could not restore", async () => {
  await saveVideoNotesPrompt("Use three bullets.")
  await expect(
    saveVideoNotesPrompt("x".repeat(VIDEO_NOTES_PROMPT_MAX + 1))
  ).rejects.toThrow(RangeError)
  expect(await readVideoNotesOverride()).toBe("Use three bullets.")
  await saveVideoNotesPrompt(` ${"y".repeat(VIDEO_NOTES_PROMPT_MAX)} `)
  expect(await readVideoNotesOverride()).toHaveLength(VIDEO_NOTES_PROMPT_MAX)
})
