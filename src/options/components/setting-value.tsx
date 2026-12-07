import { useTranslation } from "react-i18next"

/** A stored value as a small pill: On/Off for a switch, the number otherwise. */
export const SettingValue = ({ value }: { value: unknown }) => {
  const { t } = useTranslation()
  const text =
    typeof value === "boolean"
      ? t(value ? "common.toggle.on" : "common.toggle.off")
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
