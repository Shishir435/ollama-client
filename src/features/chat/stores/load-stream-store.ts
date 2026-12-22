import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import type { LoadStreamState } from "@/types"

export const loadStreamStore = create<LoadStreamState>((set) => ({
  isLoading: false,
  isStreaming: false,
  setIsLoading: (loading) => set({ isLoading: loading }),
  setIsStreaming: (streaming) => set({ isStreaming: streaming })
}))

/** Components subscribe through this name: React Compiler caches a call it cannot tell is a hook. */
const useLoadStreamStore = loadStreamStore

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
