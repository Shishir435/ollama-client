import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useEmbeddingRebuildWorkflow } from "../use-embedding-rebuild-workflow"

const mocks = vi.hoisted(() => ({
  rebuild: vi.fn(async () => undefined),
  refresh: vi.fn(async () => undefined)
}))

vi.mock("../use-embedding-dimension-stats", () => ({
  useEmbeddingDimensionStats: () => ({
    stats: { totalVectors: 2, mixedDimensions: false },
    refresh: mocks.refresh
  })
}))
vi.mock("../use-embedding-rebuild", () => ({
  useEmbeddingRebuild: () => ({
    isRebuilding: false,
    progress: null,
    error: null,
    complete: false,
    rebuild: mocks.rebuild,
    resetComplete: vi.fn()
  })
}))

describe("useEmbeddingRebuildWorkflow", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("applies a pending model without rebuilding", () => {
    const applyModelChange = vi.fn()
    const commitModelChange = vi.fn(async () => undefined)
    const { result } = renderHook(() =>
      useEmbeddingRebuildWorkflow({
        memoryEnabled: true,
        applyModelChange,
        commitModelChange
      })
    )

    act(() => result.current.requestModelChange("embed-v2", "provider-2"))
    expect(result.current.modelChangeOpen).toBe(true)

    act(() => result.current.switchModel())

    expect(applyModelChange).toHaveBeenCalledWith("embed-v2", "provider-2")
    expect(mocks.rebuild).not.toHaveBeenCalled()
    expect(result.current.modelChangeOpen).toBe(false)
  })

  it("stores a pending model before rebuilding with it", async () => {
    const applyModelChange = vi.fn()
    const commitModelChange = vi.fn(async () => {
      await Promise.resolve()
      expect(mocks.rebuild).not.toHaveBeenCalled()
    })
    const { result } = renderHook(() =>
      useEmbeddingRebuildWorkflow({
        memoryEnabled: false,
        applyModelChange,
        commitModelChange
      })
    )

    act(() => result.current.requestModelChange("embed-v3", "provider-3"))
    await act(() => result.current.switchModelAndRebuild())

    expect(commitModelChange).toHaveBeenCalledWith("embed-v3", "provider-3")
    expect(mocks.rebuild).toHaveBeenCalledOnce()
    expect(result.current.modelChangeOpen).toBe(false)
  })

  it("drops a pending model when the dialog closes", () => {
    const applyModelChange = vi.fn()
    const commitModelChange = vi.fn(async () => undefined)
    const { result } = renderHook(() =>
      useEmbeddingRebuildWorkflow({
        memoryEnabled: true,
        applyModelChange,
        commitModelChange
      })
    )

    act(() => result.current.requestModelChange("embed-v4", "provider-4"))
    act(() => result.current.setModelChangeOpen(false))
    act(() => result.current.switchModel())

    expect(result.current.modelChangeOpen).toBe(false)
    expect(applyModelChange).not.toHaveBeenCalled()
  })
})
