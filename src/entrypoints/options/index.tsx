import { createRoot } from "react-dom/client"
import { i18nReady } from "@/i18n/config"
import OptionsIndex from "@/options/index"

const app = document.getElementById("app")

if (!app) {
  throw new Error("Unable to find #app for options page")
}

const render = async () => {
  const [, history] = await Promise.all([
    i18nReady,
    import("@/lib/settings-history/settings-history")
  ])
  history.initializePortableSettingsHistory()
  createRoot(app).render(<OptionsIndex />)
}

void render()
