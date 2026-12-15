// A time to come as the command line takes it (`snooze --until`): a while from now ("30m", "2h", "3d", "1w"), a time of
// day ("9:00", "14:30": today, else tomorrow once it's past), "tomorrow" (at 9:00, or "tomorrow 8:30"), or a date and
// time Date.parse reads ("2026-03-01T09:00").

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }
/** Where "tomorrow" alone lands. */
const MORNING = '9:00'

/** `text` as ms since the epoch, from `now`; undefined for what it can't read, or a time already past. */
export function parseWhen(text: string, now = Date.now()): number | undefined {
  const said = text.trim().toLowerCase()
  const span = /^(\d+(?:\.\d+)?)\s*([mhdw])$/.exec(said)
  if (span) {
    const ms = Number(span[1]) * UNITS[span[2]!]!
    return ms > 0 ? now + ms : undefined
  }
  const tomorrow = /^tomorrow(?:\s+(?:at\s+)?(.+))?$/.exec(said)
  if (tomorrow) return atTime(tomorrow[1] ?? MORNING, now, 1)
  const clock = atTime(said, now, 0)
  if (clock !== undefined) return clock <= now ? atTime(said, now, 1) : clock
  const parsed = Date.parse(text.trim())
  return Number.isFinite(parsed) && parsed > now ? parsed : undefined
}

/** A time of day ("9", "9:30", "9am", "14:30") `days` after `now`'s day, local time; undefined for what isn't one. */
function atTime(text: string, now: number, days: number): number | undefined {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text.trim())
  if (!match) return undefined
  let hours = Number(match[1])
  const minutes = Number(match[2] ?? 0)
  if (match[3]) {
    if (hours < 1 || hours > 12) return undefined
    hours = (hours % 12) + (match[3] === 'pm' ? 12 : 0)
  }
  if (hours > 23 || minutes > 59) return undefined
  const day = new Date(now)
  day.setDate(day.getDate() + days)
  day.setHours(hours, minutes, 0, 0)
  return day.getTime()
}
