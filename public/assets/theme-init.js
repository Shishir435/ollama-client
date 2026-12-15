/**
 * Pre-paint theme. Runs synchronously from <head>, before the page's React
 * bundle, so the first frame already carries the stored theme class instead of
 * flashing light. An inline script would be refused by the extension CSP, so
 * this is an external file. The preference lives in chrome.storage, which has
 * no synchronous read; `use-theme-watcher.ts` mirrors it to localStorage under
 * this key, and a first-ever open falls back to the OS preference.
 */
;(function () {
  /** Mirrors appearanceChoices in src/lib/storage/appearance.ts; a unit test keeps them equal. */
  var CHOICES = {
    palette: ["zinc", "slate", "stone", "ocean", "forest", "violet"],
    accent: ["auto", "blue", "teal", "purple", "rose", "amber"],
    density: ["compact", "comfortable"],
    layout: ["minimal", "bubble"],
    corners: ["sharp", "subtle", "rounded"],
    syntax: ["adaptive", "paper", "midnight"]
  }
  var theme = "system"
  try {
    var stored = window.localStorage.getItem("ollama-client-theme-mirror")
    if (stored === "light" || stored === "dark" || stored === "system") {
      theme = stored
    }
  } catch (e) {}
  try {
    var prefs = JSON.parse(window.localStorage.getItem("ollama-client-appearance-mirror"))
    if (prefs) {
      var root = document.documentElement
      for (var key in CHOICES) {
        if (CHOICES[key].indexOf(prefs[key]) !== -1) root.dataset[key] = prefs[key]
      }
      if (Number.isInteger(prefs.fontSize) && prefs.fontSize >= 12 && prefs.fontSize <= 22) {
        root.style.setProperty("--chat-font-size", prefs.fontSize / 16 + "rem")
      }
    }
  } catch (e) {}
  var dark =
    theme === "dark" ||
    (theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches)
  document.documentElement.classList.add(dark ? "dark" : "light")
})()
