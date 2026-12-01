import { render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { DestinationIndicator } from "../chat-input/destination-indicator"

const { useProviderModelsMock } = vi.hoisted(() => ({
  useProviderModelsMock: vi.fn()
}))

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { host?: string }) =>
      values?.host ? `${key}:${values.host}` : key
  })
}))

vi.mock("@/features/model/hooks/use-provider-models", () => ({
  useProviderModels: useProviderModelsMock
}))

const select = (providerId: string, baseUrl: string, model = "llama3") =>
  useProviderModelsMock.mockReturnValue({
    selectedModel: model,
    selectedProviderId: providerId,
    selectedProviderBaseUrl: baseUrl,
    selectedProviderKnown: true
  })

describe("DestinationIndicator", () => {
  beforeEach(() => useProviderModelsMock.mockReset())

  it.each([
    ["a built-in with its default address", "ollama", ""],
    ["localhost", "custom:a", "http://localhost:8083/v1"],
    ["a 127.x address", "custom:a", "http://127.0.0.5:1234"],
    ["IPv6 loopback", "custom:a", "http://[::1]:8000/v1"]
  ])("says on this device for %s", (_name, id, url) => {
    select(id, url)
    render(<DestinationIndicator />)
    expect(screen.getByLabelText("chat.destination.device")).toBeTruthy()
  })

  it.each([
    ["a private LAN address", "http://192.168.1.20:11434", "192.168.1.20"],
    ["a public host", "https://api.example.com/v1", "api.example.com"]
  ])("names only the host for %s", (_name, url, host) => {
    select("custom:a", url)
    render(<DestinationIndicator />)
    expect(
      screen.getByLabelText(`chat.destination.remote:${host}`)
    ).toBeTruthy()
  })

  it("never shows credentials, path or query", () => {
    select("custom:a", "https://user:secret@api.example.com/v1/key?token=abc")
    const { container } = render(<DestinationIndicator />)
    expect(container.innerHTML).not.toMatch(/secret|token|v1\/key/)
  })

  it.each([
    [
      "no model is selected",
      {
        selectedModel: "",
        selectedProviderId: "ollama",
        selectedProviderBaseUrl: ""
      }
    ],
    [
      "the address cannot be read",
      {
        selectedModel: "m",
        selectedProviderId: "custom:a",
        selectedProviderBaseUrl: "not a url",
        selectedProviderKnown: true
      }
    ],
    [
      "the provider is only the Ollama fallback while catalogs load",
      {
        selectedModel: "m",
        selectedProviderId: "ollama",
        selectedProviderBaseUrl: "",
        selectedProviderKnown: false
      }
    ]
  ])("renders nothing when %s", (_name, value) => {
    useProviderModelsMock.mockReturnValue(value)
    const { container } = render(<DestinationIndicator />)
    expect(container.innerHTML).toBe("")
  })
})
