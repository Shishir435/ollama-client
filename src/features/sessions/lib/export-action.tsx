import type { TFunction } from "i18next"
import { Download } from "lucide-react"
import type { MenuAction } from "@/components/actions"

/** Export and its formats, the same in the menu of a message and of a chat. */
export const exportAction = (
  t: TFunction,
  handlers: {
    onPdf: () => void
    onJson: () => void
    /** Whole-chat Markdown; omitted where the unit is a single message. */
    onMarkdown?: () => void
  }
): MenuAction => ({
  key: "export",
  label: t("chat.actions.export"),
  icon: <Download className="icon-sm" />,
  choices: [
    {
      key: "pdf",
      label: t("sessions.export.format_pdf"),
      onClick: handlers.onPdf
    },
    ...(handlers.onMarkdown
      ? [
          {
            key: "markdown",
            label: t("sessions.export.format_markdown"),
            onClick: handlers.onMarkdown
          }
        ]
      : []),
    {
      key: "json",
      label: t("sessions.export.format_json"),
      onClick: handlers.onJson
    }
  ]
})
