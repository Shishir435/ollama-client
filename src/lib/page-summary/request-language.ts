/** Told in Hinglish, with an example: the name alone gets English back. */
const HINGLISH =
  'Hinglish, which is Hindi in Latin letters. Har line Hinglish mein likho, jaise "Newton ne prism se light par experiment kiya"'

/** Languages people ask for by name, in English, in their own word or in ours. */
const NAMED: [RegExp, string][] = [
  [/hinglish/i, HINGLISH],
  [/\bhindi\b|हिंदी|हिन्दी/iu, "Hindi, in Devanagari script"],
  [
    /\benglish\b|\bingl[eé]s\b|\banglais\b|\binglese\b|\benglisch\b|अंग्रे[जज़]ी|इंग्लिश|английск|英語|英语/iu,
    "English"
  ],
  [/\bspanish\b|español/iu, "Spanish"],
  [/\bfrench\b|français/iu, "French"],
  [/\bgerman\b|\bdeutsch\b/i, "German"],
  [/\bitalian[oa]?\b/i, "Italian"],
  [/\bportugu[eê]se?\b|português/iu, "Portuguese"],
  [/\brussian\b|русск/iu, "Russian"],
  [/\bjapanese\b|日本語/i, "Japanese"],
  [/\bchinese\b|中文|汉语|漢語/i, "Chinese"],
  [/\bkorean\b|한국어/i, "Korean"],
  [/\barabic\b|العربية/i, "Arabic"],
  [/\bbengali\b|\bbangla\b|বাংলা/i, "Bengali"],
  [/\btamil\b|தமிழ்/i, "Tamil"],
  [/\btelugu\b|తెలుగు/i, "Telugu"],
  [/\bmarathi\b|मराठी/i, "Marathi"],
  [/\burdu\b|اردو/i, "Urdu"],
  [/\bgujarati\b|ગુજરાતી/i, "Gujarati"]
]

const WRITTEN_IN: [RegExp, string][] = [
  [/[\u3040-\u30ff]/, "Japanese"],
  [/[\u4e00-\u9fff]/, "Chinese"],
  [/[\uac00-\ud7af]/, "Korean"],
  [/[\u0900-\u097f]/, "Hindi, in Devanagari script"],
  [/[\u0400-\u04ff]/, "Russian"],
  [
    /(?<!\p{L})(?:ka|ki|ko|karo|kar do|batao|bataiye|dijiye|iska|isko|mujhe|yeh)(?!\p{L})/iu,
    HINGLISH
  ],
  [
    /(?<!\p{L})(?:fass\w*|diese[rsn]?|dieses|bitte|seite|zusammenfass\w*)(?!\p{L})/iu,
    "German"
  ],
  [/(?<!\p{L})(?:cette|cet|vidéo|résum\p{L}+|les|moi)(?!\p{L})/iu, "French"],
  [
    /(?<!\p{L})(?:quest[ao]|riassu\p{L}+|riepilog\p{L}+|pagina)(?!\p{L})/iu,
    "Italian"
  ],
  [
    /(?<!\p{L})(?:est[ea]|página|artículo|resum(?:en|e|ir|ar)|del|por favor)(?!\p{L})/iu,
    "Spanish"
  ]
]

/**
 * The language a summary has to be in, by name. Told only to match the
 * request, a small model answers in the language of the page instead.
 * Undefined when the request does not settle it.
 */
export const requestLanguage = (request: string): string | undefined => {
  const text = request.trim()
  if (!text) return undefined
  for (const list of [NAMED, WRITTEN_IN])
    for (const [pattern, language] of list)
      if (pattern.test(text)) return language
  return /^[\x20-\x7e’‘“”]+$/.test(text) ? "English" : undefined
}
