import { readFile } from "node:fs/promises"
import type { Page } from "@playwright/test"
import { expect, test, waitForProviderDefaults } from "../../fixtures/extension"

const knowledgeSetNames = (page: Page): Promise<string[]> =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const opening = indexedDB.open("KnowledgeDatabase")
        opening.onerror = () => reject(opening.error)
        opening.onsuccess = () => {
          const database = opening.result
          const rows = database
            .transaction("knowledgeSets")
            .objectStore("knowledgeSets")
            .getAll()
          rows.onerror = () => reject(rows.error)
          rows.onsuccess = () => {
            database.close()
            resolve(rows.result.map(({ name }) => String(name)))
          }
        }
      })
  )

test("@critical backup exported by this build restores all five sections", async ({
  extension
}) => {
  const options = await extension.context.newPage()
  const base = `chrome-extension://${extension.extensionId}`
  await options.goto(base + "/manifest.json")
  await waitForProviderDefaults(options)

  /** A knowledge set of the user's own, which is what a restore once lost. */
  await options.goto(base + "/options.html?tab=knowledge")
  const library = options.locator('[data-settings-focus-id="document-library"]')
  await expect(library).toBeVisible()
  for (const more of await options
    .getByRole("button", { name: "More options" })
    .all())
    await more.click()
  await options
    .getByRole("button", { name: "Knowledge sets", exact: true })
    .click()
  await options.getByPlaceholder("Knowledge set name").first().fill("Contracts")
  await options.getByRole("button", { name: "Create", exact: true }).click()
  await expect.poll(() => knowledgeSetNames(options)).toContain("Contracts")

  await options.goto(
    base + "/options.html?tab=privacy&focus=data-migration-export"
  )
  const pending = options.waitForEvent("download")
  await options
    .getByRole("button", { name: "Export backup", exact: true })
    .click()
  const download = await pending
  expect(download.suggestedFilename()).not.toContain("partial")
  const picker = options.waitForEvent("filechooser")
  await options
    .getByRole("button", { name: "Import file", exact: true })
    .click()
  await (
    await picker
  ).setFiles({
    name: download.suggestedFilename(),
    mimeType: "application/zip",
    buffer: await readFile(await download.path())
  })
  await options
    .getByRole("button", { name: "Replace my data", exact: true })
    .click()
  const result = options.getByRole("alertdialog", { name: "Import results" })
  await expect(result.getByText("Success", { exact: true })).toHaveCount(5, {
    timeout: 15000
  })
  await expect(
    result.getByRole("button", { name: "Reload extension" })
  ).toBeVisible()
  expect(await knowledgeSetNames(options)).toContain("Contracts")
})
