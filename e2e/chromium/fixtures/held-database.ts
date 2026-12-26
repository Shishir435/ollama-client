import type { Page } from "@playwright/test"

type HeldWindow = {
  __holdDatabase: (sql: string) => void
  __releaseDatabase: () => void
}

/**
 * Lets a test keep one kind of database call from this page waiting, so a race
 * against it happens on every run. Takes effect from the page's next load.
 */
export const makeDatabaseHoldable = (page: Page) =>
  page.addInitScript(() => {
    let fragment: string | undefined
    let waiting: (() => void)[] = []
    Object.assign(window, {
      __holdDatabase: (sql: string) => {
        fragment = sql
      },
      __releaseDatabase: () => {
        const posts = waiting
        fragment = undefined
        waiting = []
        for (const post of posts) post()
      }
    })
    if (!globalThis.chrome?.runtime?.connect) return
    const connect = chrome.runtime.connect.bind(chrome.runtime)
    chrome.runtime.connect = ((info: { name?: string }) => {
      const port = connect(info)
      if (!info?.name?.startsWith("persistence-data")) return port
      const post = port.postMessage.bind(port)
      port.postMessage = (message: unknown) => {
        if (fragment && JSON.stringify(message).includes(fragment))
          waiting.push(() => post(message))
        else post(message)
      }
      return port
    }) as typeof chrome.runtime.connect
  })

/** Calls whose SQL contains `sql` wait until the release. */
export const holdDatabase = (page: Page, sql: string) =>
  page.evaluate(
    (fragment) => (window as unknown as HeldWindow).__holdDatabase(fragment),
    sql
  )

export const releaseDatabase = (page: Page) =>
  page.evaluate(() => (window as unknown as HeldWindow).__releaseDatabase())
