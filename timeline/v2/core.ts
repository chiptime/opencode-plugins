/**
 * Pure logic for the OpenCode 2 time footer. No OpenCode, Solid or DOM imports, so the tests
 * run with an injected clock and locale and need no OpenCode runtime.
 *
 * The label table, locale resolution and time formatting are mirrored from the v1 plugin at
 * ../index.ts, which does not export them. Keep both copies in sync; v1 itself stays unchanged.
 */

/** Stable plugin id, shared by the server part (index.ts) and the TUI part (tui.tsx). */
export const PLUGIN_ID = "chiptime.time-footer"

/** Each of these events ends an execution, so each records the finish time of `data.sessionID`. */
export const EXECUTION_FINISH_EVENTS = [
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
] as const

export type ExecutionFinishEventType = (typeof EXECUTION_FINISH_EVENTS)[number]

/** The subset of an OpenCode event the footer reads. */
export type ExecutionFinishEvent = {
  readonly type: ExecutionFinishEventType
  readonly data?: { readonly sessionID?: unknown }
}

export type LocaleEnv = Readonly<Record<string, string | undefined>>

/** Plugin options, same meaning as in v1: `label` wins over `locale`. */
export interface FooterOptions {
  readonly label?: unknown
  readonly locale?: unknown
}

const labels: Record<string, string> = {
  en: "Finished at",
  es: "Finalizado a las",
  pt: "Finalizado às",
  fr: "Terminé à",
  de: "Beendet um",
  it: "Finito alle",
}

function localizedLabel(locale: unknown): string | undefined {
  if (typeof locale !== "string") return
  const language = locale.toLowerCase().split(/[_\-.@]/, 1)[0].replace(/[^a-z]/g, "")
  return Object.hasOwn(labels, language) ? labels[language] : undefined
}

/** Resolves the footer label: label > locale > system (LC_ALL > LC_MESSAGES > LANG) > English. */
export function resolveLabel(options: FooterOptions = {}, env: LocaleEnv = process.env): string {
  if (typeof options.label === "string" && options.label.trim()) return options.label
  // A nonblank explicit locale opts out of system detection, even if unsupported.
  if (typeof options.locale === "string" && options.locale.trim()) {
    return localizedLabel(options.locale) ?? labels.en
  }
  for (const locale of [env.LC_ALL, env.LC_MESSAGES, env.LANG]) {
    const label = localizedLabel(locale)
    if (label) return label
  }
  return labels.en
}

/** Machine-local wall-clock time, zero-padded HH:MM:SS. */
export function formatLocalTime(date: Date): string {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((value) => String(value).padStart(2, "0"))
    .join(":")
}

/** The event surface the tracker needs; the TUI context's `data` satisfies it. */
export interface EventSource {
  readonly on: (
    type: ExecutionFinishEventType,
    handler: (event: ExecutionFinishEvent) => void,
  ) => () => void
}

export interface TimeFooterTracker {
  /** Subscribes one handler per finish event. The returned function unsubscribes all of them. */
  subscribe(source: EventSource): () => void
  /** Stores the current time as the finish time of `sessionID`; false for an unusable id. */
  record(sessionID: unknown): boolean
  /** The status text of `sessionID`, or undefined when the session has no finished execution. */
  getStatus(sessionID: string | undefined): string | undefined
}

export interface TrackerDependencies {
  /** Locale environment variables. Defaults to the process environment. */
  readonly env?: LocaleEnv
  /** Clock. Defaults to the real clock. */
  readonly now?: () => Date
  /** Plugin options `label` and `locale`, resolved with the v1 rules. */
  readonly options?: FooterOptions
  /** Called with the new status text after each recorded finish. */
  readonly onChange?: (sessionID: string, text: string) => void
}

export function createTimeFooterTracker(deps: TrackerDependencies = {}): TimeFooterTracker {
  const now = deps.now ?? (() => new Date())
  const label = resolveLabel(deps.options, deps.env ?? process.env)
  const finished = new Map<string, string>()

  const record = (sessionID: unknown): boolean => {
    if (typeof sessionID !== "string" || !sessionID) return false
    const text = `${label} ${formatLocalTime(now())}`
    finished.set(sessionID, text)
    deps.onChange?.(sessionID, text)
    return true
  }

  return {
    record,
    getStatus: (sessionID) => (sessionID ? finished.get(sessionID) : undefined),
    subscribe(source) {
      const handler = (event: ExecutionFinishEvent) => record(event.data?.sessionID)
      const unsubscribers: Array<() => void> = []
      try {
        for (const type of EXECUTION_FINISH_EVENTS) unsubscribers.push(source.on(type, handler))
      } catch (error) {
        for (const unsubscribe of unsubscribers.reverse()) unsubscribe()
        throw error
      }
      let released = false
      return () => {
        if (released) return
        released = true
        for (const unsubscribe of unsubscribers.reverse()) unsubscribe()
      }
    },
  }
}
