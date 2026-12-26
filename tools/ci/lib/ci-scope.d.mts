export interface CiScope {
  docs_only: boolean
  docs: boolean
  /** Coverage needs every test, so only `all` can check its thresholds. */
  unit: "all" | "affected" | "none"
  extension: boolean
  /** `all`, `none`, or spec names without `.spec.ts`, comma separated. */
  browser: string
  edge: boolean
  persistence: boolean
  olc: boolean
}

export const SMOKE_SPECS: string[]
export const BROWSER_AREAS: [RegExp, string[]][]
export function scopeOf(files: string[], options?: { full?: boolean }): CiScope
