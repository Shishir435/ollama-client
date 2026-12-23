import { PlugZap } from "lucide-react"
import { SwitchRow } from "@/components/layout"
import { useChatConnectorSelection } from "../hooks/use-chat-connector-selection"

/**
 * Which MCP connectors this chat may use, next to the other per-chat context
 * switches. Every enabled connector starts on, so a chat behaves as it did
 * before the picker existed; switching one off removes its tools from the
 * model's request for this chat only. Hidden while no connector is enabled.
 */
export const ChatConnectorPicker = ({
  disabled = false
}: {
  disabled?: boolean
}) => {
  const { connectors, isEnabledForChat, toggle } = useChatConnectorSelection()
  if (connectors.length === 0) return null

  return connectors.map((connector) => (
    <SwitchRow
      key={connector.id}
      icon={PlugZap}
      label={connector.name}
      checked={isEnabledForChat(connector.id)}
      disabled={disabled}
      onClick={() => void toggle(connector.id)}
    />
  ))
}
