import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/class-names"

export interface CommittedNumberFieldProps {
  id: string
  /** The stored value. The draft follows it whenever it changes elsewhere. */
  value: number
  min: number
  max: number
  step?: number
  /** Whole numbers only. Defaults to true. */
  integer?: boolean
  /** Short unit shown beside the input, e.g. "MB". */
  unit?: string
  onCommit: (value: number) => void
  className?: string
}

/**
 * Number input that keeps what the user types as text and stores a value only
 * on blur or Enter. Committing per keystroke clamps half-typed numbers ("8"
 * on the way to "8000" became the minimum), and a controlled number can never
 * be cleared. An out-of-range draft is flagged inline and never stored.
 */
export const CommittedNumberField = ({
  id,
  value,
  min,
  max,
  step,
  integer = true,
  unit,
  onCommit,
  className
}: CommittedNumberFieldProps) => {
  const { t } = useTranslation()
  const hintId = useId()
  const [draft, setDraft] = useState({ source: value, text: String(value) })
  const [invalid, setInvalid] = useState(false)
  if (draft.source !== value) {
    setDraft({ source: value, text: String(value) })
    setInvalid(false)
  }

  const commit = () => {
    const text = draft.text.trim()
    const parsed = text === "" ? Number.NaN : Number(text)
    if (
      !Number.isFinite(parsed) ||
      parsed < min ||
      parsed > max ||
      (integer && !Number.isInteger(parsed))
    ) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (parsed !== value) onCommit(parsed)
  }

  const range = { min, max, unit: unit ? ` ${unit}` : "" }

  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode={integer ? "numeric" : "decimal"}
          min={min}
          max={max}
          step={step}
          value={draft.text}
          aria-invalid={invalid || undefined}
          aria-describedby={hintId}
          onChange={(event) => {
            setDraft({ source: value, text: event.target.value })
            setInvalid(false)
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit()
          }}
        />
        {unit && <span className="text-sm text-muted-foreground">{unit}</span>}
      </div>
      <p
        id={hintId}
        role={invalid ? "alert" : undefined}
        className={cn(
          "text-xs",
          invalid ? "text-destructive" : "text-muted-foreground"
        )}>
        {t(
          invalid
            ? "settings.number_field.out_of_range"
            : "settings.number_field.range",
          range
        )}
      </p>
    </div>
  )
}
