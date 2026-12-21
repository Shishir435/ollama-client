import { useTranslation } from "react-i18next"

/**
 * A stored value as a small pill: On/Off for a switch, a number grouped in the
 * interface language, the text otherwise.
 */
export const SettingValue = ({ value }: { value: unknown }) => {
  const { t, i18n } = useTranslation()
  const text =
    typeof value === "boolean"
      ? t(value ? "common.toggle.on" : "common.toggle.off")
      : typeof value === "number" && Number.isFinite(value)
        ? new Intl.NumberFormat(i18n.language).format(value)
        : String(value)
  return (
    <span className="rounded-control border border-border bg-surface-sunken px-2 py-0.5 font-mono text-xs">
      {text}
    </span>
  )
}

/** camelCase / kebab → "Sentence case", for a field inside a config object. */
export const humanizeField = (raw: string) => {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]/g, " ")
    .toLowerCase()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
