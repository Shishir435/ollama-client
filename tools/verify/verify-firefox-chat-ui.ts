import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { Builder, By, Key, until } from "selenium-webdriver"
import firefox from "selenium-webdriver/firefox.js"
import { startFakeChatServer } from "../../e2e/chromium/fixtures/fake-chat-server"

const buildPath = resolve("build/firefox-mv2-prod")
const firefoxBin =
  process.env.FIREFOX_BIN ?? "/Applications/Firefox.app/Contents/MacOS/firefox"
const geckodriverBin =
  process.env.GECKODRIVER_BIN ?? resolve("node_modules/.bin/geckodriver")
const model = "firefox-ui-fixture"
const reply = "Firefox received the fixture reply."
const prompt = "Say hello from the Firefox toolbar."
const timeout = 20_000
const composer = By.id("chat-input-textarea")

const launch = async (origin: string): Promise<firefox.Driver> => {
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

  return (await new Builder()
    .forBrowser("firefox")
    .setFirefoxOptions(options)
    .setFirefoxService(
      new firefox.ServiceBuilder(geckodriverBin).addArguments(
        "--allow-system-access"
      )
    )
    .build()) as firefox.Driver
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
        "agent-announcement-dismissed-v1": JSON.stringify(true),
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

const main = async (): Promise<void> => {
  assert.ok(
    existsSync(resolve(buildPath, "manifest.json")),
    "Firefox production build missing. Run pnpm build:firefox."
  )
  assert.ok(
    existsSync(firefoxBin),
    "Firefox executable missing. Set FIREFOX_BIN."
  )
  const mock = await startFakeChatServer({ model, reply })
  try {
    const driver = await launch(mock.origin)
    try {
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

      await configureProvider(driver, mock.origin)
      const input = await driver.wait(until.elementLocated(composer), timeout)
      await driver.wait(until.elementIsVisible(input), timeout)
      await input.sendKeys(prompt, Key.ENTER)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            'return document.querySelector("#app").textContent.includes(arguments[0])',
            reply
          ),
        timeout,
        "The Firefox toolbar popup did not render the mock reply"
      )
      assert.ok(
        mock.chats.some(({ messages }) =>
          messages?.some(
            ({ role, content }) => role === "user" && content === prompt
          )
        ),
        "The mock provider did not receive the toolbar popup's prompt"
      )
      console.log("Firefox toolbar popup completed a mocked chat")

      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `return browser.extension.getViews({ type: "sidebar" }).some(
              (view) => view.location.href === location.href &&
                view.document.querySelector("#chat-input-textarea")?.getClientRects().length > 0
            )`
          ),
        timeout,
        "The docked Firefox sidebar did not render the chat composer"
      )
      console.log("Firefox docked sidebar rendered the chat composer")
    } finally {
      await driver.quit()
    }
  } finally {
    await mock.close()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
