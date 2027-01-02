import { defineConfig } from "wxt"
import { hooks } from "./config/wxt-hooks"
import { vite } from "./config/wxt-vite"
import { zip } from "./config/wxt-zip"
import packageJson from "./package.json"

/*
 * Manifest stays here by design: permissions, CSP, host permissions, and
 * browser_specific_settings live here. The
 * hooks and vite blocks moved to ./config because they carry build logic worth
 * unit-testing on its own — which the manifest does not.
 */

export default defineConfig({
  manifestVersion: 3,
  srcDir: "src",
  outDir: process.env.WXT_OUTPUT_DIR || "build",
  outDirTemplate: "",
  publicDir: "public",
  imports: false,
  zip,
  hooks,
  manifest: ({ browser, command }) => ({
    name: "__MSG_extName__",
    short_name: "__MSG_extShortName__",
    description: "__MSG_extDescription__",
    default_locale: "en",
    version: packageJson.version,
    // The Chromium persistence owner uses chrome.offscreen (Chrome 109+) and
    // chrome.runtime.getContexts (Chrome 116+); 116 is the real floor for
    // durable chat history on Chromium, so the manifest states it honestly.
    ...(browser === "firefox" ? {} : { minimum_chrome_version: "116" }),
    homepage_url: packageJson.homepage,
    icons: {
      16: "assets/icon-16.png",
      32: "assets/icon-32.png",
      48: "assets/icon-48.png",
      64: "assets/icon-64.png",
      128: "assets/icon-128.png"
    },
    action: {
      default_title: "__MSG_actionDefaultTitle__",
      default_icon: {
        16: "assets/icon-16.png",
        32: "assets/icon-32.png",
        48: "assets/icon-48.png",
        64: "assets/icon-64.png",
        128: "assets/icon-128.png"
      }
    },
    omnibox: {
      keyword: "olc"
    },
    host_permissions: ["<all_urls>"],
    permissions: [
      "storage",
      // Chat history, vectors, and (0.12.4+) OPFS SQLite share the extension
      // origin's quota; unlimitedStorage removes eviction risk and, on
      // Firefox, makes the storage persistent without a user prompt. It adds
      // no install-time permission warning.
      "unlimitedStorage",
      "tabs",
      "scripting",
      "contextMenus",
      // offscreen: production permission — the hidden document that hosts
      // the single SQLite worker owning durable chat history (Chromium only).
      // Page tools check excluded frame URLs and read the user's tab groups.
      // webRequest + webRequestBlocking (Firefox only): Firefox has no DNR,
      // so a blocking listener removes `Origin` from the extension's own
      // requests to configured providers (firefox-origin-guard.ts). Neither
      // adds a permission prompt: <all_urls> already covers the hosts.
      ...(browser === "firefox"
        ? ["webRequest", "webRequestBlocking"]
        : [
            "sidePanel",
            "declarativeNetRequest",
            "offscreen",
            "webNavigation",
            // Site icons from the browser's own store, so no site is asked for
            // one. <all_urls> already covers its permission warning.
            "favicon",
            "tabGroups"
          ])
    ],
    // Optional API permissions requested from the Permissions UI.
    // Declared so they can be requested at runtime via src/lib/permissions.ts;
    // NOT granted until a feature asks the user. Standing `permissions` stays
    // minimal. Host access (`<all_urls>`) is intentionally not optional.
    optional_permissions: [
      "bookmarks",
      "history",
      "notifications",
      "downloads",
      // Standing on Chromium; Firefox's tabGroups API is newer, so it stays
      // something a user turns on there.
      ...(browser === "firefox" ? ["tabGroups"] : []),
      "alarms",
      "sessions"
    ],
    // Browser-level keyboard command. Uses the reserved name that toggles the
    // panel natively: on Chromium `_execute_action` mirrors a toolbar-icon click
    // (with `openPanelOnActionClick`, open and close), which a custom command
    // calling `sidePanel.open()` cannot do. Firefox runs Manifest V2, which does
    // not know that name, and has its own for the sidebar. Rebindable in the
    // browser's shortcut settings; it may drop the default on conflict.
    commands: {
      [browser === "firefox" ? "_execute_sidebar_action" : "_execute_action"]: {
        suggested_key: {
          default: "Alt+Shift+O",
          // Firefox keeps Command+Shift+O on a Mac for its own Library window.
          mac: browser === "firefox" ? "MacCtrl+Shift+O" : "Command+Shift+O"
        }
      }
    },
    web_accessible_resources: [
      {
        resources: [
          "assets/*.wasm",
          "assets/selection-locales/*.json",
          "chunks/*.js",
          "content-scripts/*.css"
        ],
        matches: ["<all_urls>"]
      }
    ],
    /**
     * Lets the bundled model use several threads of one worker, which takes a
     * sixth of the memory of as many workers. "credentialless" still loads a
     * picture from another site, without its cookies. Firefox has no such keys.
     */
    ...(browser === "firefox"
      ? {}
      : {
          cross_origin_embedder_policy: { value: "credentialless" },
          cross_origin_opener_policy: { value: "same-origin" }
        }),
    content_security_policy: {
      extension_pages: [
        "script-src 'self' 'wasm-unsafe-eval'",
        // Dev serves every module from the Vite dev server, including the
        // chat-db worker: `new Worker(new URL("./chat-db-worker.ts",
        // import.meta.url))` resolves to that origin because `import.meta.url`
        // does. WXT adds the origin to script-src for us but not to worker-src,
        // so the worker was refused before it ran and durable chat history could
        // never migrate to OPFS under `pnpm dev`. Port-agnostic so a non-default
        // dev port still works. Store builds keep 'self' only — they resolve the
        // worker to a bundled /assets chunk and never need this.
        command === "serve"
          ? "worker-src 'self' http://localhost:* http://127.0.0.1:*"
          : "worker-src 'self'",
        /**
         * An HTML preview shows a model's markup in a frame of this page. The
         * frame's own policy cannot stop a refresh or a link from loading a
         * site into it, and with that telling the site something; this can.
         */
        "frame-src 'self'",
        "connect-src 'self' http://*:* https://*:* ws://*:* wss://*:*",
        "object-src 'self'"
      ].join("; ")
    },
    // Firefox only: Chrome and Edge do not know this key, and the add-on ID is
    // an email address their packages have no reason to carry.
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "shishirchaurasiya435@gmail.com",
              // Packaged inference uses ES module workers (Firefox 114+).
              strict_min_version: "114.0",
              data_collection_permissions: {
                required: ["none"]
              }
            }
          }
        }
      : {})
  }),

  vite
})
