import type { TFunction } from "i18next"
import { Braces, FileText, Hash } from "lucide-react"
import type { MenuActionGroup } from "@/components/actions"

/** The export formats, the same in the menu of a message and of a chat. */
export const exportActionGroup = (
  t: TFunction,
  handlers: {
    onPdf: () => void
    onJson: () => void
    /** Whole-chat Markdown; omitted where the unit is a single message. */
    onMarkdown?: () => void
  }
): MenuActionGroup => ({
  key: "export",
  label: t("chat.actions.export"),
  actions: [
    {
      key: "pdf",
      label: t("sessions.export.format_pdf"),
      icon: <FileText className="icon-sm" />,
      onClick: handlers.onPdf
    },
    ...(handlers.onMarkdown
      ? [
          {
            key: "markdown",
            label: t("sessions.export.format_markdown"),
            icon: <Hash className="icon-sm" />,
            onClick: handlers.onMarkdown
          }
        ]
      : []),
    {
      key: "json",
      label: t("sessions.export.format_json"),
      icon: <Braces className="icon-sm" />,
      onClick: handlers.onJson
    }
  ]
})
