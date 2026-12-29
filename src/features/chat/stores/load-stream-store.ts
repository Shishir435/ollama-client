import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import type { LoadStreamState } from "@/types"

export const loadStreamStore = create<LoadStreamState>((set) => ({
  isLoading: false,
  isStreaming: false,
  answeringSessionId: null,
  setIsLoading: (loading) => set({ isLoading: loading }),
  setIsStreaming: (streaming) => set({ isStreaming: streaming }),
  setAnsweringSession: (sessionId) => set({ answeringSessionId: sessionId })
}))

/** Whether the running answer, if there is one, belongs to this chat. */
export const isAnsweringIn = (
  {
    isLoading,
    isStreaming,
    answeringSessionId
  }: Pick<LoadStreamState, "isLoading" | "isStreaming" | "answeringSessionId">,
  sessionId: string | null
): boolean =>
  (isLoading || isStreaming) &&
  (answeringSessionId === null || answeringSessionId === sessionId)

/** Components subscribe through this name: React Compiler caches a call it cannot tell is a hook. */
const useLoadStreamStore = loadStreamStore

export const useIsAnsweringIn = (sessionId: string | null): boolean =>
  useLoadStreamStore((state) => isAnsweringIn(state, sessionId))

/** Whether this panel is answering at all, in whichever chat. */
export const useLoadStream = () => {
  return useLoadStreamStore(
    useShallow((s) => ({
      isLoading: s.isLoading,
      isStreaming: s.isStreaming,
      setIsLoading: s.setIsLoading,
      setIsStreaming: s.setIsStreaming
    }))
  )
}
