import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { SectionStack } from "@/components/layout"
import { SettingsRow } from "@/components/settings"
import { Kbd } from "@/components/ui/kbd"
import { AgentSettings } from "@/features/agent/components/agent-settings"
import { browser, supportsCommands } from "@/lib/browser-api"

export default function AgentSettingsTab() {
  const { t } = useTranslation()
  const [shortcut, setShortcut] = useState<string>()
  useEffect(() => {
    if (!supportsCommands()) return
    const readShortcut = async () => {
      const commands = await browser.commands.getAll().catch(() => [])
      setShortcut(commands.find((item) => item.name === "stop-agent")?.shortcut)
    }
    void readShortcut()
    window.addEventListener("focus", readShortcut)
    return () => window.removeEventListener("focus", readShortcut)
  }, [])
  return (
    <SectionStack>
      <AgentSettings />
      {shortcut && (
        <SettingsRow
          label={t("agent.unattended.stop_menu")}
          control={<Kbd>{shortcut}</Kbd>}
        />
      )}
    </SectionStack>
  )
}
