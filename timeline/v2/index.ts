import { Plugin } from "@opencode/plugin"
import { PLUGIN_ID } from "./core"

/**
 * Server part of the OpenCode 2 time footer. OpenCode 2 loads a plugin directory through this
 * entry, which only names the plugin: plugins can no longer append to assistant text, so the
 * footer itself is rendered by the TUI part (tui.tsx).
 */
export default Plugin.define({
  id: PLUGIN_ID,
  setup() {},
})
