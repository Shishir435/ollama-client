/** Longer addresses are embedded data or tracking, and would crowd out the page. */
const MAX_ADDRESS_CHARS = 2000

/** An address the page reader added after a link's words, which the page does not show. */
const ADDED_ADDRESS = / ?<https?:\/\/[^\s<>]+>/g

/** The start of an added address, where the text was cut before its end. */
const CUT_ADDRESS =
  / ?<(?:h|ht|htt|https?|https?:|https?:\/|https?:\/\/[^\s<>]*)?(?:…|\.\.\.)?$/

export const stripLinkAddresses = (text: string): string =>
  text.replace(ADDED_ADDRESS, "").replace(CUT_ADDRESS, "")

/** The web address a link attribute holds, without any sign-in details in it. */
export const webAddress = (
  value: string | null | undefined,
  base?: string
): string | undefined => {
  const text = value?.trim()
  if (!text) return undefined
  try {
    const url = new URL(text, base)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    url.username = ""
    url.password = ""
    const address = url.href.replace(/</g, "%3C").replace(/>/g, "%3E")
    return address.length <= MAX_ADDRESS_CHARS ? address : undefined
  } catch {
    return undefined
  }
}
