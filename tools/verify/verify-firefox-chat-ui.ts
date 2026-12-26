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
import { findInProfile } from "../../e2e/chromium/fixtures/storage-scan"

const artifactRoot = resolve("artifacts/e2e/firefox-ui")
const buildPath = resolve("build/firefox-mv2-prod")
const firefoxBin =
  process.env.FIREFOX_BIN ?? "/Applications/Firefox.app/Contents/MacOS/firefox"
const geckodriverBin =
  process.env.GECKODRIVER_BIN ?? resolve("node_modules/.bin/geckodriver")
const model = "firefox-ui-fixture"
const tabReply = "The chat tab received its fixture reply."
const sidebarReply = "The docked sidebar received its fixture reply."
const tabPrompt = "Say hello from the Firefox chat tab."
const sidebarPrompt = "Say hello from the docked Firefox sidebar."
const temporaryPrompt = "Remember the marker herring-4410 for a moment."
const temporaryReply = "The temporary chat heard herring-4410."
const omniboxPrompt = "Say hello from the address bar."
const selectedText = "Herons nest near the northern shore."
const pageTitle = "Heron field notes"
const findQuery = "putting it in the fridge overnight"
const foundText = "refrigerate the shaped dough"
const pages = {
  "/bread": `<!doctype html><html lang="en"><title>Baking with sourdough</title>
    <p>A starter is flour and water left to ferment on the kitchen counter. Feed it regularly with equal parts of both and it stays active for years, whatever kind of flour you happen to have at home.</p>
    <p>Because proofing takes so long, many bakers refrigerate the shaped dough until the next morning.</p>
    <p>Score the top with a sharp blade just before baking so that the loaf can open where you want it to. A shallow cut at a low angle gives the crust its ear, while a deep one lets the steam escape too early.</p></html>`,
  "/herons": `<!doctype html><title>${pageTitle}</title><p id="text">${selectedText}</p>`
}
const timeout = 20_000
const composer = By.id("chat-input-textarea")
const findSidebarView = `const [sidebar] = browser.extension.getViews({ type: "sidebar" })`

/**
 * Whether a chat asks this question. Pages and remembered chats come before the
 * question, and may quote an earlier one; only the open tab's details follow it.
 */
const hasPrompt = (chat: ChatBody, prompt: string): boolean => {
  const [question] = lastUserContent([chat]).split("\n\n<runtime_context>")
  return question === prompt || question.endsWith("\n" + prompt)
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
  /** The browser's own menus are only reachable when Firefox draws them. */
  options.setPreference("widget.macos.native-context-menus", false)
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
    pages,
    reply: (chat) => {
      if (hasPrompt(chat, temporaryPrompt)) return temporaryReply
      return hasPrompt(chat, sidebarPrompt) ? sidebarReply : tabReply
    }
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

      const inBrowser = async <T>(run: () => Promise<T>): Promise<T> => {
        await driver.setContext(firefox.Context.CHROME)
        try {
          return await run()
        } finally {
          await driver.setContext(firefox.Context.CONTENT)
        }
      }
      const waitForSidebar = (open: boolean, message: string) =>
        inBrowser(() =>
          driver.wait(
            () =>
              driver.executeScript<boolean>(
                "return (window.SidebarController.isOpen && window.SidebarController.currentID === arguments[0]) === arguments[1]",
                sidebarId,
                open
              ),
            timeout,
            message
          )
        )
      const clickToolbarButton = () =>
        inBrowser(async () => {
          const button = await driver.wait(
            until.elementLocated(toolbarButton),
            timeout
          )
          await button.click()
        })
      const toolbarButton = By.css(
        `#${toolbarId} .unified-extensions-item-action-button`
      )
      /** Right-click for real, then pick our entry from the menu Firefox built. */
      const chooseFromMenu = async (menu: string, label: string) => {
        const item = await driver.wait(
          until.elementLocated(
            By.xpath(
              `//*[@id="${menu}"]//*[local-name()="menuitem" and @label="${label}"]`
            )
          ),
          timeout,
          `Firefox's ${menu} has no "${label}"`
        )
        await driver.executeScript(
          `const [item] = arguments
          const menu = item.closest("menupopup")
          if (menu.state === "open") menu.activateItem(item)
          else item.doCommand()`,
          item
        )
      }

      await waitForSidebar(
        true,
        "Installing the add-on did not open the docked Firefox sidebar"
      )
      await inBrowser(() =>
        driver.executeScript(
          "window.CustomizableUI.addWidgetToArea(arguments[0], window.CustomizableUI.AREA_NAVBAR)",
          toolbarId
        )
      )
      await clickToolbarButton()
      await waitForSidebar(
        false,
        "The toolbar button did not close the open sidebar"
      )
      await clickToolbarButton()
      await waitForSidebar(true, "The toolbar button did not open the sidebar")

      const pressShortcut = () =>
        inBrowser(() => {
          const key = process.platform === "darwin" ? Key.CONTROL : Key.ALT
          return driver
            .actions()
            .keyDown(key)
            .keyDown(Key.SHIFT)
            .sendKeys("o")
            .keyUp(Key.SHIFT)
            .keyUp(key)
            .perform()
        })
      await pressShortcut()
      await waitForSidebar(false, "The shortcut did not close the sidebar")
      await pressShortcut()
      await waitForSidebar(true, "The shortcut did not open the sidebar")
      assert.deepEqual(
        await driver.getAllWindowHandles(),
        handles,
        "The toolbar button or the shortcut opened a window or a tab"
      )
      console.log("Firefox toolbar button and shortcut toggled the sidebar")

      const openTabFromToolbarMenu = () =>
        inBrowser(async () => {
          await driver
            .actions()
            .contextClick(await driver.findElement(toolbarButton))
            .perform()
          await chooseFromMenu("toolbar-context-menu", "Open chat in tab")
        })
      await openTabFromToolbarMenu()
      const chatTab = await driver.wait(
        async () =>
          (await driver.getAllWindowHandles()).find(
            (handle) => !handles.includes(handle)
          ),
        timeout,
        "The toolbar button's menu did not open a chat tab"
      )
      assert.ok(chatTab, "Firefox did not expose a chat tab handle")
      await driver.switchTo().window(chatTab)
      await driver.wait(
        until.urlMatches(
          /^moz-extension:\/\/[^/]+\/sidepanel\.html\?view=tab(#|$)/
        ),
        timeout
      )

      const guide = await driver.wait(
        until.elementLocated(By.css('[role="dialog"]')),
        timeout
      )
      await driver.wait(until.elementIsVisible(guide), timeout)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `return document.activeElement?.matches('[role="dialog"] h2') && document.activeElement.textContent.includes("Where should your AI run?")`
          ),
        timeout,
        "The setup heading did not receive keyboard focus"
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
        "Firefox setup opened with keyboard focus and remembered dismissal"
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
      await input.sendKeys(tabPrompt, Key.ENTER)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            'return document.querySelector("#app").textContent.includes(arguments[0])',
            tabReply
          ),
        timeout,
        "The Firefox chat tab did not render the mock reply"
      )
      assert.ok(
        mock.chats.some((chat) => hasPrompt(chat, tabPrompt)),
        "The mock provider did not receive the chat tab's prompt"
      )
      console.log("Firefox chat tab completed a mocked chat")

      const press = async (label: string) => {
        const button = await driver.wait(
          until.elementLocated(
            By.xpath(
              `//button[@aria-label="${label}" or normalize-space(.)="${label}"]`
            )
          ),
          timeout,
          `Firefox did not show "${label}"`
        )
        await button.click()
      }
      const waitForText = (text: string) =>
        driver.wait(
          () =>
            driver.executeScript<boolean>(
              "return document.body.innerText.includes(arguments[0])",
              text
            ),
          timeout,
          `Firefox did not show "${text}"`
        )
      await press("New temporary chat")
      await waitForText("This chat is not saved in this extension")
      await driver.findElement(composer).sendKeys(temporaryPrompt, Key.ENTER)
      await waitForText(temporaryReply)
      await press("New chat")
      await press("Leave chat")
      await driver.wait(
        async () =>
          !(await driver.executeScript<boolean>(
            "return document.body.innerText.includes(arguments[0])",
            temporaryReply
          )),
        timeout,
        "Leaving the temporary chat did not close it"
      )
      /** Firefox writes its caches a moment later. */
      await driver.sleep(3000)
      const profile = (await driver.getCapabilities()).get("moz:profile")
      assert.ok(typeof profile === "string", "Firefox named no profile")
      assert.notDeepEqual(
        findInProfile(profile, tabPrompt),
        [],
        "The search did not find an ordinary chat in the profile"
      )
      assert.deepEqual(
        findInProfile(profile, "herring-4410"),
        [],
        "The temporary chat left text in the Firefox profile"
      )
      console.log("Firefox kept nothing of a temporary chat on disk")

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
      await driver.executeScript("window.neverReloaded = true")
      await driver.executeScript(
        `${findSidebarView}
        sidebar.document.querySelector('button[aria-label="Open in tab"]').click()`
      )
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `const bodies = [...document.querySelectorAll("[data-message-body]")]
              .map((body) => body.innerText.trim())
            return bodies.length === 2 && bodies[0].includes(arguments[0]) && bodies[1].includes(arguments[1])`,
            sidebarPrompt,
            sidebarReply
          ),
        timeout,
        "The chat tab did not show the sidebar's turn exactly once"
      )
      console.log(
        "Firefox docked sidebar completed a mocked chat and handed it to the tab"
      )

      assert.ok(mainWindow)
      await driver.switchTo().window(mainWindow)
      await driver.get(`${mock.origin}/herons`)
      await driver.executeScript(
        'getSelection().selectAllChildren(document.querySelector("#text"))'
      )
      await clickToolbarButton()
      await waitForSidebar(
        false,
        "The toolbar button did not close the sidebar"
      )
      await driver
        .actions()
        .contextClick(await driver.findElement(By.id("text")))
        .perform()
      await inBrowser(() =>
        chooseFromMenu("contentAreaContextMenu", "Ask Ollama Client about this")
      )
      await waitForSidebar(
        true,
        "The page's context menu did not open the sidebar"
      )
      await driver.switchTo().window(chatTab)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `${findSidebarView}
            return sidebar?.document.querySelector("#chat-input-textarea")?.value.includes(arguments[0])`,
            selectedText
          ),
        timeout,
        "The sidebar did not receive the selected text"
      )
      assert.equal(
        await driver.executeScript<string>(
          `return document.querySelector("#chat-input-textarea").value`
        ),
        "",
        "The chat tab took the selected text as well"
      )
      console.log("Firefox context menu opened the sidebar with the selection")

      await driver.switchTo().window(mainWindow)
      await driver.executeScript("getSelection().removeAllRanges()")
      /** Headless Firefox leaves the last menu up, and it would answer instead. */
      await inBrowser(() =>
        driver.executeScript(
          'document.getElementById("contentAreaContextMenu").hidePopup()'
        )
      )
      await driver
        .actions()
        .contextClick(await driver.findElement(By.id("text")))
        .perform()
      await inBrowser(() =>
        chooseFromMenu("contentAreaContextMenu", "Find on this page")
      )
      /** The sidebar can be driven only from the chat tab, and then follows. */
      await driver.switchTo().window(chatTab)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `${findSidebarView}
            const input = sidebar.document.querySelector('[role="dialog"] input')
            if (!input) return false
            Object.getOwnPropertyDescriptor(sidebar.HTMLInputElement.prototype, "value")
              .set.call(input, arguments[0])
            input.dispatchEvent(new sidebar.InputEvent("input", { bubbles: true }))
            return true`,
            findQuery
          ),
        timeout,
        "The sidebar did not open the page search"
      )
      await driver.switchTo().window(mainWindow)
      await driver.get(`${mock.origin}/bread`)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `return [...(CSS.highlights.get("olc-find-current") ?? [])]
              .join("").includes(arguments[0])`,
            foundText
          ),
        timeout,
        "The sidebar did not mark the passage that means the same"
      )
      await clickToolbarButton()
      await waitForSidebar(
        false,
        "The toolbar button did not close the sidebar"
      )
      await driver.wait(
        () => driver.executeScript<boolean>("return CSS.highlights.size === 0"),
        timeout,
        "Closing the sidebar left marks in the page"
      )
      await clickToolbarButton()
      await waitForSidebar(true, "The toolbar button did not open the sidebar")
      console.log("Firefox sidebar found a passage by its meaning")

      await driver.switchTo().window(mainWindow)
      await clickToolbarButton()
      await waitForSidebar(
        false,
        "The toolbar button did not close the sidebar"
      )
      /** An empty page leaves the address bar empty, so typing starts clean. */
      await driver.get("about:blank")
      const tabCount = (await driver.getAllWindowHandles()).length
      await inBrowser(async () => {
        const address = await driver.findElement(By.id("urlbar-input"))
        await address.click()
        /** Keys sent before the focus has moved go to the page instead. */
        await driver.wait(
          async () => {
            await address.sendKeys("o")
            return driver.executeScript<boolean>("return gURLBar.value === 'o'")
          },
          timeout,
          "The address bar did not take the keyboard"
        )
        for (const character of `lc ${omniboxPrompt}`)
          await address.sendKeys(character)
        /** Enter counts for the add-on only once its suggestion is listed. */
        await driver.wait(
          () =>
            driver.executeScript<boolean>(
              "return gURLBar.view.selectedResult?.payload.keyword === 'olc'"
            ),
          timeout,
          "The address bar did not offer the add-on"
        )
        await address.sendKeys(Key.ENTER)
      })
      await driver.wait(
        async () => mock.chats.some((chat) => hasPrompt(chat, omniboxPrompt)),
        timeout,
        "The address bar question never reached the model"
      )
      const sidebarTookIt = await inBrowser(() =>
        driver.executeScript<boolean>("return window.SidebarController.isOpen")
      )
      assert.equal(
        mock.chats.filter((chat) => hasPrompt(chat, omniboxPrompt)).length,
        1,
        "The address bar question was asked twice"
      )
      assert.equal(
        (await driver.getAllWindowHandles()).length,
        tabCount,
        "The address bar question opened another tab"
      )
      console.log(
        `Firefox address bar question answered in the ${sidebarTookIt ? "sidebar" : "chat tab"}`
      )

      await driver.get(`${mock.origin}/herons`)
      await openTabFromToolbarMenu()
      await driver.switchTo().window(chatTab)
      await driver.wait(
        () =>
          driver.executeScript<boolean>(
            `return document.visibilityState === "visible" && window.neverReloaded === true &&
              document.querySelector("#app").innerText.includes(arguments[0])`,
            pageTitle
          ),
        timeout,
        "The chat tab was not reused, or did not name the last web page"
      )
      assert.equal(
        (await driver.getAllWindowHandles()).length,
        tabCount,
        "The toolbar button's menu opened a second chat tab"
      )
      console.log("Firefox chat tab was reused and named the last web page")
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
