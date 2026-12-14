import { afterEach, describe, expect, test } from "bun:test"
import {
  EXECUTION_FINISH_EVENTS,
  PLUGIN_ID,
  createTimeFooterTracker,
  formatLocalTime,
  resolveLabel,
  type EventSource,
  type ExecutionFinishEvent,
  type ExecutionFinishEventType,
} from "./core"

type Listener = (event: ExecutionFinishEvent) => void

function createFakeEventSource() {
  const listeners = new Map<ExecutionFinishEventType, Set<Listener>>()
  const activeCount = () => {
    let count = 0
    for (const set of listeners.values()) count += set.size
    return count
  }

  const source: EventSource = {
    on(type, handler) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(handler)
      return () => {
        set!.delete(handler)
      }
    },
  }

  const emit = (type: ExecutionFinishEventType, sessionID?: string) => {
    const event: ExecutionFinishEvent =
      sessionID === undefined ? { type, data: {} } : { type, data: { sessionID } }
    for (const handler of [...(listeners.get(type) ?? [])]) {
      handler(event)
    }
  }

  return { source, emit, listeners, activeCount }
}

function fixedClock(isoInstant: string) {
  let current = new Date(isoInstant)
  return {
    now: () => current,
    set: (nextIsoInstant: string) => {
      current = new Date(nextIsoInstant)
    },
  }
}

const originalTZ = process.env.TZ

afterEach(() => {
  if (originalTZ === undefined) delete process.env.TZ
  else process.env.TZ = originalTZ
})

describe("timeline v2 core", () => {
  test("exports the stable plugin id and finish event list", () => {
    expect(PLUGIN_ID).toBe("chiptime.time-footer")
    expect(EXECUTION_FINISH_EVENTS).toEqual([
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
    ])
  })

  test.each([
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
  ] as const)("rule (a): records the finish time on %s for event.data.sessionID", (eventType) => {
    process.env.TZ = "America/New_York"
    const clock = fixedClock("2026-01-15T08:04:05Z")
    const fake = createFakeEventSource()
    const tracker = createTimeFooterTracker({
      env: {},
      now: clock.now,
    })

    const cleanup = tracker.subscribe(fake.source)
    fake.emit(eventType, "session-1")

    expect(tracker.getStatus("session-1")).toBe("Finished at 03:04:05")
    cleanup()
  })

  test("rule (b): uses v1 locale labels and local zero-padded HH:MM:SS (including DST)", () => {
    process.env.TZ = "America/New_York"
    const winterClock = fixedClock("2026-01-15T08:04:05Z")
    const summerClock = fixedClock("2026-07-15T08:04:05Z")

    expect(formatLocalTime(winterClock.now())).toBe("03:04:05")
    expect(formatLocalTime(summerClock.now())).toBe("04:04:05")

    const spanish = createTimeFooterTracker({
      env: { LANG: "es_ES.UTF-8" },
      now: winterClock.now,
    })
    spanish.record("s-es")
    expect(spanish.getStatus("s-es")).toBe("Finalizado a las 03:04:05")

    const unknown = createTimeFooterTracker({
      env: { LANG: "ja_JP.UTF-8" },
      now: summerClock.now,
    })
    unknown.record("s-ja")
    expect(unknown.getStatus("s-ja")).toBe("Finished at 04:04:05")
  })

  test.each([
    ["en", "Finished at"],
    ["es", "Finalizado a las"],
    ["pt", "Finalizado às"],
    ["fr", "Terminé à"],
    ["de", "Beendet um"],
    ["it", "Finito alle"],
    ["ES", "Finalizado a las"],
    ["es-ES", "Finalizado a las"],
    ["PT_br", "Finalizado às"],
    ["de_DE.UTF-8", "Beendet um"],
    ["fr.UTF-8", "Terminé à"],
    ["it@euro", "Finito alle"],
  ])("rule (b): resolves v1 built-in label for explicit locale %s", (locale, expectedLabel) => {
    expect(resolveLabel({ locale }, { LC_ALL: "en_US.UTF-8" })).toBe(expectedLabel)
  })

  test("rule (b): preserves v1 precedence (label > locale > LC_ALL > LC_MESSAGES > LANG > English)", () => {
    expect(
      resolveLabel({ label: "  Custom  ", locale: "fr" }, { LC_ALL: "de_DE.UTF-8" }),
    ).toBe("  Custom  ")
    expect(resolveLabel({ locale: "ja" }, { LC_ALL: "es_ES.UTF-8" })).toBe("Finished at")
    expect(resolveLabel({}, { LC_ALL: "de_DE.UTF-8", LC_MESSAGES: "fr_FR.UTF-8", LANG: "es_ES.UTF-8" })).toBe(
      "Beendet um",
    )
    expect(resolveLabel({}, { LC_ALL: "C.UTF-8", LC_MESSAGES: "fr_FR.UTF-8", LANG: "es_ES.UTF-8" })).toBe(
      "Terminé à",
    )
    expect(resolveLabel({}, { LC_ALL: "POSIX", LC_MESSAGES: "ja_JP.UTF-8", LANG: "pt_BR.UTF-8" })).toBe(
      "Finalizado às",
    )
    expect(resolveLabel({ locale: "toString" }, { LC_ALL: "es_ES.UTF-8" })).toBe("Finished at")
  })

  test("rule (c): returns undefined for a session with no finished execution or undefined/empty sessionID", () => {
    process.env.TZ = "UTC"
    const clock = fixedClock("2026-01-15T14:05:09Z")
    const fake = createFakeEventSource()
    const updates: Array<[string, string]> = []
    const tracker = createTimeFooterTracker({
      env: { LANG: "es_ES.UTF-8" },
      now: clock.now,
      onChange: (sessionID, text) => updates.push([sessionID, text]),
    })

    const cleanup = tracker.subscribe(fake.source)

    expect(tracker.getStatus(undefined)).toBeUndefined()
    expect(tracker.getStatus("")).toBeUndefined()
    expect(tracker.getStatus("session-never-finished")).toBeUndefined()
    expect(tracker.getStatus("toString")).toBeUndefined()
    expect(tracker.getStatus("__proto__")).toBeUndefined()

    // Rejected/empty sessionID events must leave stored state and updates unchanged.
    fake.emit("session.execution.succeeded", undefined)
    fake.emit("session.execution.failed", "")
    expect(updates).toEqual([])
    expect(tracker.getStatus(undefined)).toBeUndefined()
    expect(tracker.getStatus("")).toBeUndefined()

    cleanup()
  })

  test("rule (d): a later finish event overwrites the earlier time for the same session and notifies reactive subscribers", () => {
    process.env.TZ = "UTC"
    const clock = fixedClock("2026-01-15T10:11:12Z")
    const fake = createFakeEventSource()
    const updates: Array<[string, string]> = []
    const tracker = createTimeFooterTracker({
      env: { LANG: "es_ES.UTF-8" },
      now: clock.now,
      onChange: (sessionID, text) => updates.push([sessionID, text]),
    })

    const cleanup = tracker.subscribe(fake.source)
    fake.emit("session.execution.succeeded", "session-1")
    expect(tracker.getStatus("session-1")).toBe("Finalizado a las 10:11:12")

    clock.set("2026-01-15T10:15:30Z")
    fake.emit("session.execution.interrupted", "session-1")
    expect(tracker.getStatus("session-1")).toBe("Finalizado a las 10:15:30")

    clock.set("2026-01-15T10:20:01Z")
    fake.emit("session.execution.failed", "session-1")
    expect(tracker.getStatus("session-1")).toBe("Finalizado a las 10:20:01")

    expect(updates).toEqual([
      ["session-1", "Finalizado a las 10:11:12"],
      ["session-1", "Finalizado a las 10:15:30"],
      ["session-1", "Finalizado a las 10:20:01"],
    ])
    cleanup()
  })

  test("rule (e): events for other sessions do not leak", () => {
    process.env.TZ = "UTC"
    const clock = fixedClock("2026-01-15T09:00:01Z")
    const fake = createFakeEventSource()
    const tracker = createTimeFooterTracker({
      env: {},
      now: clock.now,
    })

    const cleanup = tracker.subscribe(fake.source)
    fake.emit("session.execution.succeeded", "session-a")

    expect(tracker.getStatus("session-a")).toBe("Finished at 09:00:01")
    expect(tracker.getStatus("session-b")).toBeUndefined()

    clock.set("2026-01-15T09:05:02Z")
    fake.emit("session.execution.failed", "session-b")

    expect(tracker.getStatus("session-a")).toBe("Finished at 09:00:01")
    expect(tracker.getStatus("session-b")).toBe("Finished at 09:05:02")
    expect(tracker.getStatus("session-c")).toBeUndefined()

    cleanup()
  })

  test("rule (f): cleanup unsubscribes all listeners and ignores later events", () => {
    process.env.TZ = "UTC"
    const clock = fixedClock("2026-01-15T12:00:00Z")
    const fake = createFakeEventSource()
    const updates: Array<[string, string]> = []
    const tracker = createTimeFooterTracker({
      env: {},
      now: clock.now,
      onChange: (sessionID, text) => updates.push([sessionID, text]),
    })

    const cleanup = tracker.subscribe(fake.source)
    expect(fake.activeCount()).toBe(3)

    fake.emit("session.execution.succeeded", "session-1")
    expect(tracker.getStatus("session-1")).toBe("Finished at 12:00:00")

    cleanup()
    expect(fake.activeCount()).toBe(0)
    // Calling cleanup again must remain safe and idempotent.
    cleanup()
    expect(fake.activeCount()).toBe(0)

    clock.set("2026-01-15T12:30:00Z")
    fake.emit("session.execution.succeeded", "session-1")
    fake.emit("session.execution.failed", "session-2")
    fake.emit("session.execution.interrupted", "session-3")

    expect(tracker.getStatus("session-1")).toBe("Finished at 12:00:00")
    expect(tracker.getStatus("session-2")).toBeUndefined()
    expect(tracker.getStatus("session-3")).toBeUndefined()
    expect(updates).toEqual([["session-1", "Finished at 12:00:00"]])
  })

  test("rule (f): unwinds already-registered listeners if a subscription throws", () => {
    const unsubscribed: string[] = []
    let calls = 0
    const brokenSource: EventSource = {
      on(type) {
        calls += 1
        if (calls === 3) throw new Error("subscribe failed")
        return () => unsubscribed.push(type)
      },
    }

    const tracker = createTimeFooterTracker({ env: {} })
    expect(() => tracker.subscribe(brokenSource)).toThrow("subscribe failed")
    // Last registered, first released (LIFO); the one that threw was never registered.
    expect(unsubscribed).toEqual([
      "session.execution.failed",
      "session.execution.succeeded",
    ])
  })
})
