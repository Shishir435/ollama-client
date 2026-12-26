import { useEffect, useState } from "react"
import { findSiteIcon, type SiteIconRequest } from "@/lib/site-icon"

/** Kept so a list opened again shows its icons at once. */
const found = new Map<string, string>()

/** The icon the browser has for a page, or undefined until and unless it has. */
export const useSiteIcon = ({ title, url, tabId }: SiteIconRequest) => {
  const key =
    url || tabId !== undefined ? JSON.stringify([tabId, url, title]) : ""
  const [icon, setIcon] = useState(() => ({ key, src: found.get(key) }))

  useEffect(() => {
    if (!key) return
    let isCurrent = true
    void findSiteIcon({ title, url, tabId })
      .catch(() => undefined)
      .then((src) => {
        if (src) found.set(key, src)
        if (isCurrent) setIcon({ key, src })
      })
    return () => {
      isCurrent = false
    }
  }, [key, title, url, tabId])

  return icon.key === key ? icon.src : undefined
}
