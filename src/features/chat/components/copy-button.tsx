import { Check, Copy } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TooltipActionButton } from "@/components/actions"
import { chatIconBtnCls } from "@/features/chat/lib/chat-styles"
import { logger } from "@/lib/logger"

export const CopyButton = ({
  text,
  label
}: {
  text: string
  label?: string
}) => {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const copyLabel = label ?? t("chat.actions.copy")

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch (error) {
      logger.error("Clipboard write failed", "CopyButton", { error })
      return
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <TooltipActionButton
      ariaLabel={copyLabel}
      tooltip={copied ? t("chat.actions.copied") : copyLabel}
      size="icon"
      variant="ghost"
      className={chatIconBtnCls}
      onClick={handleCopy}
      icon={
        copied ? (
          <Check className="icon-xs text-status-success-text" />
        ) : (
          <Copy className="icon-xs" />
        )
      }
    />
  )
}
