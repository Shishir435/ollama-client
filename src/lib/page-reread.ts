import type { PageReread } from "@/types"

/**
 * The page was read before, so only reading further moves it again. `as_shown`
 * is a refresh nobody asked for: scrolling the page every few seconds would
 * disturb its reader and lose what "Keep reading" had brought.
 */
export const rereadOptions = (how: PageReread | "as_shown") => {
  if (how === "further") return { keepReading: true }
  if (how === "as_shown") return { alreadyScrolled: true }
  return { wholePage: how === "whole", alreadyScrolled: true }
}
