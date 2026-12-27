/** Letters and digits only, so line breaks and punctuation cannot hide a match. */
export const squash = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "")

const words = (text: string): string =>
  ` ${text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .replace(/\b(a|an|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `

/** Whether a reply names one of the accepted answers, as whole words. */
export const names = (reply: string, answers: string[]): boolean =>
  answers.some((answer) => {
    const wanted = words(answer)
    return wanted.trim() !== "" && words(reply).includes(wanted)
  })

/** The range a share of `total` most likely lies in (Wilson, 95%). */
export const interval = (hits: number, total: number): [number, number] => {
  if (!total) return [0, 1]
  const z = 1.96
  const share = hits / total
  const scale = 1 + z ** 2 / total
  const middle = (share + z ** 2 / (2 * total)) / scale
  const reach =
    (z * Math.sqrt((share * (1 - share)) / total + z ** 2 / (4 * total ** 2))) /
    scale
  return [Math.max(0, middle - reach), Math.min(1, middle + reach)]
}

/**
 * How likely a gap this large is when two versions are equally good, from the
 * questions only one of them got right (McNemar, exact).
 */
export const chanceOfNoGain = (before: boolean[], after: boolean[]): number => {
  let gained = 0
  let lost = 0
  after.forEach((hit, index) => {
    if (hit && !before[index]) gained++
    if (!hit && before[index]) lost++
  })
  const total = gained + lost
  /** As a logarithm: 0.5 ** total is stored as zero past 1,074 questions. */
  let term = total * Math.log(0.5)
  let tail = 0
  for (let count = 0; count <= Math.min(gained, lost); count++) {
    tail += Math.exp(term)
    term += Math.log((total - count) / (count + 1))
  }
  return Math.min(1, 2 * tail)
}
