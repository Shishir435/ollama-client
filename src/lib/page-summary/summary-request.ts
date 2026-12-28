/**
 * Recognizes a message that asks for a whole page, video or article to be
 * summed up. A summary needs every part of the page; a question needs the few
 * passages that answer it, so anything about one topic is left to the search.
 */

export type SummaryStyle =
  /** The app's own form: an overview and the points of every part. */
  | "outline"
  /** The message says what it wants, so the answer follows the message. */
  | "directed"

const MAX_REQUEST_CHARS = 240

const SUMMARY =
  /\b(?:summar(?:i[sz]e[ds]?|i[sz]ing|i[sz]ation|y|ies)|sum (?:it |this |that )?up|tl;?dr|overview|recap|gist|(?:key|main|important) (?:points?|takeaways?|ideas?|insights?|lessons?)|takeaways?|(?:take|make|write|give me) (?:\w+ )?notes|explain (?=(?:this|the) (?:whole |entire )?(?:web ?page|page|article|video|post|paper|talk|podcast|lecture))|zusammenfass\w*|fass\w*(?= .{0,40}zusammen)|res[uú]m\p{L}*|r[ée]sum\p{L}*|riassu\p{L}*|riepilog\p{L}*|saransh)(?![\p{L}\p{M}])|(?:кратк\p{L}* (?:пере|излож|содерж|обзор)|перескаж|пересказ|резюм|суммир|подытож|обобщ|сводк|सारांश|संक्षेप|समरी|सार(?= |$)|要約|要点|まとめ|总结|總結|概括|摘要|概述|归纳|歸納)/iu

/** "What is this about?" on a page is a request for its summary too. */
const ABOUT_THIS =
  /^(?:so |and |ok,? )?what(?:'s|’s|s| is| are)? (?:this|the|it) ?(?:whole |entire )?(?:web ?page|page|article|video|post|blog(?: post)?|paper|talk|podcast|lecture|story|site|website|tab)? ?(?:is )?(?:all )?about\s*[?.!]*$/i

const PAGE =
  /\b(?:(?:web ?)?(?:page|site)|article|video|clip|post|blog|paper|doc(?:ument)?|pdf|tab|thread|talk|podcast|interview|lecture|lesson|episode|story|essay|report|transcript|newsletter|this|it|seite|artikel|dieses?|página|artículo|v[ií]deo|esto|este|esta|vidéo|cette|cet|ce|ça|pagina|articolo|questa|questo|is|iska|isko|ye|yeh)(?![\p{L}\p{M}])|(?:страниц|стать|видео|это|पेज|पृष्ठ|लेख|वीडियो|विडियो|इस|यह|ページ|記事|動画|ビデオ|これ|この|页面|頁面|网页|網頁|文章|视频|視頻|影片|这|這|本文)/iu

/** The chat itself, or text pasted with the message: not the page. */
const OTHER_SOURCE =
  /\b(?:our|chat|conversation|discussion|(?:your|last|previous|earlier) (?:answer|reply|response|message)s?|you (?:said|wrote)|the following|below|unterhaltung|gespräch|conversación|conversazione)\b|разговор|переписк|बातचीत|会話|チャット|对话|對話|聊天/iu

/** One subject or one stretch of the page. */
const NARROW =
  /\b(?:about|regarding|concerning|on (?:the|how|why|what)|relat(?:ed|ing) to|(?:first|last|next|second|third|final) (?:\w+ )?(?:minutes?|half|part|section|chapter|paragraphs?|hour)|(?:section|chapter|part|paragraph|slide|page) (?:\d+|on|about|where)|comments?|between|from \d|after \d|before \d|until \d|\d{1,2}:\d{2}|über|sobre|acerca|concernant|à propos|riguardo|ke bare|ke baare)(?![\p{L}\p{M}])|(?:के बारे|(?:^|\s)(?:о|об|про)\s|について|に関する|关于|關於|有关)/iu

/** A form the outline does not have, or a reader it was not written for. */
const FORM =
  /\b(?:(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+|a few|single|short|brief\w*|quick\w*|concise\w*) |in (?:a|an) |as (?:a|an) |into |like |for (?:a|an|my|the|kids|children|beginners|someone)|table|tweet|paragraphs?|sentences?|words|lines?|bullet points?|bullets?|simple|simply|plain|eli5|detail\w*|in depth|focus\w*|only|just|without|include|compare|critique|then|also|satz|sätzen|stichpunkt\w*|frases?|párrafos?|phrases?|paragraphes?|frasi|punti)(?![\p{L}\p{M}])|(?:предложени|пункт|абзац|словах|वाक्य|बिंदु|文で|行で|箇条書き|文字|句话|句話|段话|\d+ ?(?:条|点|つ|個))/iu

/** Politeness and glue around a bare "summary", once summary words are gone. */
const FILLER =
  /\b(?:please|pls|plz|can|could|would|will|you|i|me|us|give|get|write|make|create|show|tell|do|want|need|like|the|a|an|of|to|for|in|and|my|now|here|current|whole|entire|full|quick|hey|hi|thanks?|kindly|what|are|is|s|from|bitte|zusammen|mir|kannst|du|eine?|por favor|un|una|puedes|s'il te plaît|peux|tu|fais|moi|per favore|puoi|mi|fare|karo|kar|do|dijiye|batao|bataiye|mujhe|ka|ki|ko|hindi|english|hinglish|spanish|german|french|italian|russian|japanese|chinese|korean|portuguese|arabic|bengali|tamil|telugu|marathi|urdu|gujarati)\b/giu

export const pageSummaryStyle = (
  message: string,
  /** Whether the message brings a page, so "Summarize" alone names it. */
  hasPage: boolean
): SummaryStyle | undefined => {
  const request = message.replace(/\s+/g, " ").trim()
  if (!request) return hasPage ? "outline" : undefined
  if (request.length > MAX_REQUEST_CHARS || OTHER_SOURCE.test(request))
    return undefined
  if (ABOUT_THIS.test(request)) return "outline"
  if (!SUMMARY.test(request) || NARROW.test(request)) return undefined
  const words = request
    .replace(new RegExp(SUMMARY.source, "giu"), " ")
    .replace(new RegExp(FORM.source, "giu"), " ")
    .replace(FILLER, " ")
  /** "Summarize the pricing" is about the pricing, whatever the page. */
  const named = PAGE.test(words)
  const extra = words
    .replace(new RegExp(PAGE.source, "giu"), " ")
    .replace(FILLER, " ")
    .match(/[\p{L}\p{M}\p{N}]{3,}/gu)
  if (!named && (extra || !hasPage)) return undefined
  return FORM.test(request) || (extra?.length ?? 0) > 2 ? "directed" : "outline"
}

const CURRENT_PAGE =
  /\b(?:(?:this|the|current|open) (?:web ?)?(?:page|site|website|article|video|clip|post|blog|paper|pdf|tab|talk|podcast|interview|lecture|lesson|episode|story|essay)|diese\w* (?:seite|artikel|video)|(?:est[ea]|del|de la) (?:página|artículo|v[ií]deo)|cette (?:page|vidéo)|cet article|quest[ao] (?:pagina|articolo|video)|(?:is|ye|yeh) (?:page|video|article))(?![\p{L}\p{M}])|(?:эт\p{L}+ (?:страниц|стать|видео)|इस (?:पेज|पृष्ठ|लेख|वीडियो|विडियो)|この(?:ページ|記事|動画|ビデオ)|[这這][个個篇]?(?:页面|頁面|网页|網頁|文章|视频|視頻|影片))/iu

/** Whether the message says "this page", "this video" or the like. */
export const namesCurrentPage = (message: string): boolean =>
  CURRENT_PAGE.test(message)

/** Longer than this and a message without the page's name is about something. */
const MAX_BARE_CHARS = 40

/**
 * Whether a message that brought no page means the one in front of the reader:
 * it says so, or it opens a chat with nothing but "Summarize".
 */
export const asksForCurrentPage = (
  message: string,
  emptyChat: boolean
): boolean => {
  const style = pageSummaryStyle(message, true)
  return (
    message.trim() !== "" &&
    style !== undefined &&
    (namesCurrentPage(message) ||
      (emptyChat && message.trim().length <= MAX_BARE_CHARS))
  )
}
