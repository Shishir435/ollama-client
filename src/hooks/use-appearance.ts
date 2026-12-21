import { createContext, useLayoutEffect } from "react"
import { useSetting } from "@/hooks/use-setting"
import { appearanceSetting, applyAppearance } from "@/lib/storage/appearance"

export const useAppearance = () => {
  const setting = useSetting(appearanceSetting)
  const [value, , { isLoading }] = setting
  useLayoutEffect(() => {
    if (isLoading) return
    applyAppearance(document.documentElement, value)
    try {
      localStorage.setItem(
        "ollama-client-appearance-mirror",
        JSON.stringify(value)
      )
    } catch {
      // The pre-paint mirror is optional when localStorage is blocked.
    }
  }, [value, isLoading])
  return setting
}

export const AppearanceContext = createContext<ReturnType<
  typeof useAppearance
> | null>(null)
