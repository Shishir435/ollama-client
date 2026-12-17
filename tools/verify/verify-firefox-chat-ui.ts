import assert from "node:assert/strict"
import { closeSync, existsSync, openSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { Builder, By, Key, until } from "selenium-webdriver"
import firefox from "selenium-webdriver/firefox.js"
import {
  type ChatBody,
  lastUserContent,
  startFakeChatServer
} from "../../e2e/chromium/fixtures/fake-chat-server"

const artifactRoot = resolve("artifacts/e2e/firefox-ui")
const buildPath = resolve("build/firefox-mv2-prod")
const firefoxBin =
  process.env.FIREFOX_BIN ?? "/Applications/Firefox.app/Contents/MacOS/firefox"
const geckodriverBin =
  process.env.GECKODRIVER_BIN ?? resolve("node_modules/.bin/geckodriver")
const model = "firefox-ui-fixture"
const popupReply = "The popup received its fixture reply."
const sidebarReply = "The docked sidebar received its fixture reply."
const popupPrompt = "Say hello from the Firefox toolbar."
const sidebarPrompt = "Say hello from the docked Firefox sidebar."
const timeout = 20_000
const composer = By.id("chat-input-textarea")
const findSidebarView = `const sidebar = browser.extension.getViews({ type: "sidebar" })
  .find((view) => view.location.href === location.href)`

const hasPrompt = (chat: ChatBody, prompt: string): boolean => {
  const content = lastUserContent([chat])
  return content === prompt || content.startsWith(prompt + "\n")
}

const launch = async (
  origin: string,
  evidenceDir: string
): Promise<firefox.Driver> => {
  const options = new firefox.Options().setBinary(firefoxBin)
  if (!process.argv.includes("--headful")) options.addArguments("-headless")

  /** Route other requests to the mock server, which never forwards them. */
  const proxy = new URL(origin).host
  const pac = `function FindProxyForURL(url) {
    return url.startsWith(${JSON.stringify(origin + "/")})
      ? "DIRECT"
      : ${JSON.stringify("PROXY " + proxy)}
  }`
  options.setPreference("network.proxy.type", 2)
  options.setPreference("network.proxy.allow_hijacking_localhost", true)
  options.setPreference(
    "network.proxy.autoconfig_url",
    `data:application/x-ns-proxy-autoconfig,${encodeURIComponent(pac)}`
  )

  options.setPreference("devtools.console.stdout.content", true)
  const log = openSync(resolve(evidenceDir, "geckodriver.log"), "w")
  try {
    return (await new Builder()
      .forBrowser("firefox")
      .setFirefoxOptions(options)
      .setFirefoxService(
        new firefox.ServiceBuilder(geckodriverBin)
          .addArguments("--allow-system-access")
          .enableVerboseLogging()
          .setStdio(["ignore", log, log])
      )
      .build()) as firefox.Driver
  } finally {
    closeSync(log)
  }
}

const configureProvider = async (
  driver: firefox.Driver,
  origin: string
): Promise<void> => {
  await driver.wait(
    () =>
      driver.executeScript<boolean>(
        'return browser.storage.sync.get("llm_providers_config_v1").then(values => values.llm_providers_config_v1 !== undefined)'
      ),
    timeout,
    "Firefox did not initialize provider settings"
  )
  await driver.executeScript(
    `const [origin, model] = arguments
    return Promise.all([
      browser.storage.local.set({
        "onboarding-state-v2": JSON.stringify({ version: 2, stage: "complete" }),
        "embeddings-bundled-notice-dismissed": JSON.stringify(true)
      }),
      browser.storage.sync.set({
        llm_providers_config_v1: JSON.stringify([
          { id: "ollama", type: "ollama", name: "Fixture Ollama", enabled: true, baseUrl: origin }
        ]),
        "provider-selected-model-ref": JSON.stringify({ providerId: "ollama", modelId: model })
      })
    ])`,
    origin,
    model
  )
  await driver.navigate().refresh()
}

const saveScreenshot = async (
  driver: firefox.Driver,
  path: string,
  prepare?: () => Promise<void>
): Promise<void> => {
  try {
    await prepare?.()
    const screenshot = await driver.takeScreenshot()
    await writeFile(path, screenshot, "base64")
  } catch (error) {
    console.warn(`Could not capture ${path}`, error)
  }
}

const main = async (): Promise<void> => {
  assert.ok(
    existsSync(resolve(buildPath, "manifest.json")),
    "Firefox production build missing. Run pnpm build:firefox."
  )
  assert.ok(
    existsSync(firefoxBin),
    "Firefox executable missing. Set FIREFOX_BIN."
  )
  await mkdir(artifactRoot, { recursive: true })
  const evidenceDir = await mkdtemp(resolve(artifactRoot, "run-"))
  const mock = await startFakeChatServer({
    model,
    reply: (chat) =>
      hasPrompt(chat, sidebarPrompt) ? sidebarReply : popupReply
  })
  try {
    const driver = await launch(mock.origin, evidenceDir)
    let mainWindow: string | undefined
    try {
      mainWindow = await driver.getWindowHandle()
      const addonId = await driver.installAddon(buildPath, true)
      const widget = addonId.toLowerCase().replace(/[^a-z0-9_-]/g, "_")
      const sidebarId = `${widget}-sidebar-action`
      const toolbarId = `${widget}-browser-action`
      const handles = await driver.getAllWindowHandles()

      await driver.setContext(firefox.Context.CHROME)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            "return window.SidebarController.isOpen && window.SidebarController.currentID === arguments[0]",
            sidebarId
          ),
        timeout,
        "Installing the add-on did not open the docked Firefox sidebar"
      )
      await driver.executeScript(
        "window.CustomizableUI.addWidgetToArea(arguments[0], window.CustomizableUI.AREA_NAVBAR)",
        toolbarId
      )

      const button = await driver.wait(
        until.elementLocated(
          By.css(`#${toolbarId} .unified-extensions-item-action-button`)
        ),
        timeout
      )
      await button.click()
      await driver.setContext(firefox.Context.CONTENT)
      const popup = await driver.wait(
        async () =>
          (await driver.getAllWindowHandles()).find(
            (handle) => !handles.includes(handle)
          ),
        timeout,
        "Clicking the Firefox toolbar action did not open a popup"
      )
      assert.ok(popup, "Firefox did not expose a popup window handle")
      await driver.switchTo().window(popup)
      await driver.wait(
        until.urlMatches(/^moz-extension:\/\/[^/]+\/sidepanel\.html$/),
        timeout
      )

      assert.equal(
        await driver.executeScript<string>(
          "return browser.windows.getCurrent().then(({ type }) => type)"
        ),
        "popup",
        "The Firefox toolbar action opened a tab or a normal window"
      )

      const guide = await driver.wait(
        until.elementLocated(By.css('[role="dialog"]')),
        timeout
      )
      await driver.wait(until.elementIsVisible(guide), timeout)
      const next = await driver.wait(
        until.elementLocated(
          By.xpath('//button[normalize-space(.)="Continue"]')
        ),
        timeout
      )
      await next.click()
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `return document.activeElement?.matches('[role="dialog"] h2') && document.activeElement.textContent.includes("Choose a provider")`
          ),
        timeout,
        "The next setup heading did not receive keyboard focus"
      )
      await driver.actions().sendKeys(Key.ESCAPE).perform()
      await driver.wait(
        () =>
          driver.executeScript<boolean>(`
        return browser.storage.local.get("onboarding-state-v2").then(values =>
          JSON.parse(values["onboarding-state-v2"]).stage === "complete"
        )`),
        timeout,
        "Closing first-run setup did not persist"
      )
      console.log(
        "Firefox setup advanced with keyboard focus and remembered dismissal"
      )
      await configureProvider(driver, mock.origin)
      const input = await driver.wait(until.elementLocated(composer), timeout)
      await driver.wait(until.elementIsVisible(input), timeout)
      assert.equal(
        await driver.executeScript<boolean>(
          `return performance.getEntriesByType("resource").some(entry=>entry.name.includes("/first-run-permissions-dialog-"))`
        ),
        false,
        "Completed setup loaded the guide again"
      )
      await input.sendKeys(popupPrompt, Key.ENTER)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            'return document.querySelector("#app").textContent.includes(arguments[0])',
            popupReply
          ),
        timeout,
        "The Firefox toolbar popup did not render the mock reply"
      )
      assert.ok(
        mock.chats.some((chat) => hasPrompt(chat, popupPrompt)),
        "The mock provider did not receive the toolbar popup's prompt"
      )
      console.log("Firefox toolbar popup completed a mocked chat")

      /** Firefox exposes the real docked document as a sidebar view. */
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `${findSidebarView}
            return !!sidebar?.document.querySelector("#chat-input-textarea")?.getClientRects().length`
          ),
        timeout,
        "The docked Firefox sidebar did not render the chat composer"
      )
      await driver.executeScript(
        `${findSidebarView}
        const input = sidebar.document.querySelector("#chat-input-textarea")
        Object.getOwnPropertyDescriptor(sidebar.HTMLTextAreaElement.prototype, "value")
          .set.call(input, arguments[0])
        input.dispatchEvent(new sidebar.InputEvent("input", { bubbles: true }))`,
        sidebarPrompt
      )
      await driver.executeScript(
        `${findSidebarView}
        sidebar.document.querySelector("#chat-input-textarea").dispatchEvent(
          new sidebar.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
        )`
      )
      await driver.wait(
        async () =>
          mock.chats.some((chat) => hasPrompt(chat, sidebarPrompt)) &&
          (await driver.executeScript<boolean>(
            `${findSidebarView}
            const content = sidebar?.document.querySelector("#app").innerText
            return content?.includes(arguments[0]) && content.includes(arguments[1])`,
            sidebarPrompt,
            sidebarReply
          )),
        timeout,
        "The docked Firefox sidebar did not complete the mocked chat"
      )
      console.log("Firefox docked sidebar completed a mocked chat")
    } catch (error) {
      await saveScreenshot(driver, resolve(evidenceDir, "active-view.png"))
      await saveScreenshot(
        driver,
        resolve(evidenceDir, "browser-window.png"),
        async () => {
          await driver.setContext(firefox.Context.CONTENT)
          if (mainWindow) await driver.switchTo().window(mainWindow)
          await driver.setContext(firefox.Context.CHROME)
        }
      )
      throw error
    } finally {
      await driver.quit()
    }
  } catch (error) {
    console.error(`Firefox failure evidence: ${evidenceDir}`)
    throw error
  } finally {
    await mock.close()
  }
  await rm(evidenceDir, { recursive: true })
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
