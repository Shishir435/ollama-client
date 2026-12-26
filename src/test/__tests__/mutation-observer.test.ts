import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { expect, it, vi } from "vitest"

const collectGarbage = () => {
  setFlagsFromString("--expose-gc")
  runInNewContext("gc")()
}

it("an observer still reports changes after a garbage collection", async () => {
  const seen = vi.fn()
  const observer = new MutationObserver(seen)
  observer.observe(document.body, { childList: true, subtree: true })
  /** A `WeakRef` cannot be cleared in the task that made it. */
  await new Promise((resolve) => setTimeout(resolve, 0))
  collectGarbage()
  document.body.append(document.createElement("p"))
  await vi.waitFor(() => expect(seen).toHaveBeenCalledOnce())
  observer.disconnect()
})
