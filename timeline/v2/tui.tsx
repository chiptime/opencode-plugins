import { Plugin } from "@opencode/plugin/tui"
import { Show } from "solid-js"
import { createStore } from "solid-js/store"
import { PLUGIN_ID, createTimeFooterTracker } from "./core"

/**
 * TUI part of the OpenCode 2 time footer.
 *
 * OpenCode 2 plugins cannot append to assistant text (no `experimental.text.complete`), so the
 * v1 footer becomes a status line: when an execution of a session finishes, its local time is
 * shown in that session's prompt footer. The state is in memory, so a time appears only for
 * executions that finish while this TUI is running.
 */
export default Plugin.define({
  id: PLUGIN_ID,
  setup(ctx) {
    // Status text per session. A Solid store keeps the slot render reactive.
    const [finished, setFinished] = createStore<Record<string, string | undefined>>({})
    const tracker = createTimeFooterTracker({
      options: ctx.options,
      onChange: (sessionID, text) => setFinished(sessionID, text),
    })

    const unsubscribe = tracker.subscribe(ctx.data)
    let release = () => {}
    try {
      release = ctx.ui.slot({
        append: "prompt.footer.status",
        render: (props) => {
          const status = () => (props.sessionID ? finished[props.sessionID] : undefined)
          return (
            <Show when={status()}>
              <text fg={ctx.theme.text.muted}>{status()}</text>
            </Show>
          )
        },
      })
    } catch (error) {
      unsubscribe()
      throw error
    }

    return () => {
      unsubscribe()
      release()
    }
  },
})
