import { useEffect } from "react"
import { useStatusChecks } from "./use-status-checks"

/**
 * Reports how many Status checks need the user, for the sidebar's dot. It is
 * its own lazy chunk so the checks' hooks never weigh on the first paint of
 * a settings page that is not Status.
 */
export default function StatusAttentionProbe({
  agentAvailable,
  onAttention
}: {
  agentAvailable: boolean
  onAttention: (count: number) => void
}) {
  const { attention } = useStatusChecks({ agentAvailable })
  const count = attention.length
  useEffect(() => onAttention(count), [count, onAttention])
  return null
}
