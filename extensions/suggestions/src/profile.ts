// The `suggestions` key a profile may set (`superego.profileKey`): how its threads' suggestions go. `false` turns them
// off; else which of the composer's commands they may offer, and a line or two on what kind of thread it is, for the
// model to read. Checked as a profile loads, merged over `extends`, and told on its card.

/** The profile key. */
export const PROFILE_KEY = 'suggestions'

/** The composer's commands a suggestion may be: `/archive`, `/clear` (start over) and the schedules extension's `/schedule`. */
export const COMMAND_NAMES = ['archive', 'clear', 'schedule'] as const
export type CommandName = (typeof COMMAND_NAMES)[number]

/**
 * A profile's say in its threads' suggestions: `false`, none at all. Else `commands`, which of the composer's commands
 * they may suggest (each allowed unless set `false`; only where the thread has it); and `guidance`, what kind of thread
 * it is, as the suggestion model reads it ("This thread leads a project: its work is ongoing…").
 */
export type ProfileSuggestions = false | {
  commands?: { [name in CommandName]?: boolean }
  guidance?: string
}

/** How long `guidance` may be, in characters: it goes into every ask. */
export const GUIDANCE_MAX = 600

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Why a profile's value won't do, in a line, if it won't. */
export function profileSuggestionsProblem(value: unknown): string | undefined {
  const shape = `${PROFILE_KEY}: false, or { commands?: { archive?, clear?, schedule?: boolean }, guidance?: string }`
  if (value === false) return undefined
  if (!isObject(value)) return `${shape}, not ${JSON.stringify(value)}`
  for (const key of Object.keys(value)) if (key !== 'commands' && key !== 'guidance') return `${PROFILE_KEY}: unknown key ${key} (${shape})`
  const { commands, guidance } = value
  if (commands !== undefined) {
    if (!isObject(commands)) return `${PROFILE_KEY}.commands: an object of booleans by command (archive, clear, schedule)`
    for (const [name, on] of Object.entries(commands)) {
      if (!(COMMAND_NAMES as readonly string[]).includes(name)) return `${PROFILE_KEY}.commands: unknown command ${name} (archive, clear, schedule)`
      if (typeof on !== 'boolean') return `${PROFILE_KEY}.commands.${name}: true or false`
    }
  }
  if (guidance !== undefined) {
    if (typeof guidance !== 'string' || !guidance.trim()) return `${PROFILE_KEY}.guidance: a line or two of text`
    if (guidance.length > GUIDANCE_MAX) return `${PROFILE_KEY}.guidance: at most ${GUIDANCE_MAX} characters`
  }
  return undefined
}

/**
 * With `extends`: the profile's own over the base's. `false` either way is the own value's; two objects merge field by
 * field, the own `guidance` replacing the base's and `commands` merged by command.
 */
export function mergeProfileSuggestions(base: ProfileSuggestions, own: ProfileSuggestions): ProfileSuggestions {
  if (own === false || base === false) return own
  const commands = { ...base.commands, ...own.commands }
  const guidance = own.guidance ?? base.guidance
  return { ...(Object.keys(commands).length ? { commands } : {}), ...(guidance !== undefined ? { guidance } : {}) }
}

/** What a profile's value brings, for its card: "off", the commands it takes away ("no /archive"), its guidance. */
export function profileSuggestionsBrings(value: ProfileSuggestions): string[] {
  if (value === false) return ['off']
  return [
    ...COMMAND_NAMES.filter((name) => value.commands?.[name] === false).map((name) => `no /${name}`),
    ...(value.guidance ? ['own guidance'] : []),
  ]
}
