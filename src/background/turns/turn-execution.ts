import { keepWorkerAwake } from "@/lib/worker-heartbeat"

/**
 * Startup recovery can read a row a live submission just created. SQL permits
 * generating → generating for restart recovery, so it cannot distinguish two
 * producers in the same worker. Claim before the first await and hold through
 * cleanup; a replacement worker starts empty and may recover the durable row.
 */
const activeTurns = new Set<string>()

/** How long a stopped turn may take to settle before the restore goes on. */
const SETTLE_MS = 5000

let pause: { ended: Promise<void>; end: () => void } | undefined
let writesHeld = false
let generation = 0
const settled = new Set<() => void>()

export const executingTurnIds = (): string[] => [...activeTurns]

/** Rows this worker knows by number are being replaced: write to none of them. */
export const turnWritesHeld = (): boolean => writesHeld

/**
 * Changes when a restore replaces the chat rows. A turn that learned its row
 * numbers under another value must not run: they now name restored messages.
 */
export const rowGeneration = (): number => generation

/** Resolves at once, unless a restore holds new turns back. */
export const turnsAllowed = (): Promise<void> | undefined => pause?.ended

/** Hold new turns, stop the running ones, then keep late ones from writing. */
export const pauseTurns = async (
  stopRunning: () => Promise<unknown>
): Promise<void> => {
  if (!pause) {
    let end = () => {}
    const ended = new Promise<void>((resolve) => {
      end = resolve
    })
    pause = { ended, end }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const idle = new Promise<void>((resolve) => {
    if (!activeTurns.size) resolve()
    else settled.add(resolve)
    timer = setTimeout(resolve, SETTLE_MS)
  })
  void stopRunning()
  await idle
  clearTimeout(timer)
  settled.clear()
  writesHeld = pause !== undefined
}

/** A turn that ignored its stop still knows old rows, so it is waited out. */
export const resumeTurns = (rowsReplaced: boolean): void => {
  if (rowsReplaced) generation += 1
  const lift = () => {
    writesHeld = false
    pause?.end()
    pause = undefined
  }
  if (activeTurns.size && writesHeld) settled.add(lift)
  else lift()
}

export const isTurnExecuting = (turnId: string): boolean =>
  activeTurns.has(turnId)

/** Also keeps the worker alive, or it can end while the model is still silent. */
export const claimTurnExecution = (
  turnId: string
): (() => void) | undefined => {
  if (activeTurns.has(turnId)) return undefined
  activeTurns.add(turnId)
  const allowSleep = keepWorkerAwake()
  let released = false
  return () => {
    if (released) return
    released = true
    activeTurns.delete(turnId)
    allowSleep()
    if (activeTurns.size) return
    for (const resolve of settled) resolve()
    settled.clear()
  }
}
