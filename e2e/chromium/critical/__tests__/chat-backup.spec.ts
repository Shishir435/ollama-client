import { readFile } from "node:fs/promises"
import { expect, test, waitForProviderDefaults } from "../../fixtures/extension"

test("@critical backup exported by this build restores all five sections", async ({
  extension
}) => {
  const options = await extension.context.newPage()
  const base = `chrome-extension://${extension.extensionId}`
  await options.goto(base + "/manifest.json")
  await waitForProviderDefaults(options)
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
    .getByRole("button", { name: "Import backup", exact: true })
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
})
