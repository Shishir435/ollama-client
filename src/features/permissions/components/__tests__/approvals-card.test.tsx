import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NO_ORIGIN } from "@/lib/tools/approval/approval-policy"
import { ApprovalsCard } from "../approvals-card"

const mocks = vi.hoisted(() => ({
  grants: {} as Record<string, unknown>,
  revokeApprovalGrant: vi.fn(),
  clearAllApprovalGrants: vi.fn()
}))

vi.mock("@/hooks/use-setting", () => ({
  useSetting: () => [mocks.grants, vi.fn(), { isLoading: false }]
}))
vi.mock("@/lib/tools/approval/approval-grants", () => ({
  revokeApprovalGrant: mocks.revokeApprovalGrant,
  clearAllApprovalGrants: mocks.clearAllApprovalGrants
}))

describe("ApprovalsCard", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.grants = {
      old: { toolName: "a", origin: "https://old.example", grantedAt: 1 },
      newest: { toolName: "b", origin: "https://new.example", grantedAt: 3 },
      middle: { toolName: "c", origin: NO_ORIGIN, grantedAt: 2 }
    }
  })

  it("lists the newest approval first", () => {
    render(<ApprovalsCard />)
    expect(
      screen
        .getAllByText(/example$|approvals.origin_any$/)
        .map((origin) => origin.textContent)
    ).toEqual([
      "https://new.example",
      "settings.permissions.approvals.origin_any",
      "https://old.example"
    ])
  })

  it("revokes the approval beside the button, or all of them", () => {
    render(<ApprovalsCard />)
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "settings.permissions.approvals.revoke"
      })[0]
    )
    expect(mocks.revokeApprovalGrant).toHaveBeenCalledExactlyOnceWith("newest")
    expect(mocks.clearAllApprovalGrants).not.toHaveBeenCalled()
    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.permissions.approvals.clear_all"
      })
    )
    expect(mocks.clearAllApprovalGrants).toHaveBeenCalledOnce()
  })

  it("says so when nothing is approved", () => {
    mocks.grants = {}
    render(<ApprovalsCard />)
    expect(
      screen.getByText("settings.permissions.approvals.empty")
    ).toBeInTheDocument()
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })
})
