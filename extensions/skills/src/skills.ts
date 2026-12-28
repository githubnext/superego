// Skills from the project's `.agents/skills`, from ~/.agents/skills, the folder agents share, and the app's own: each a
// folder with a SKILL.md (its name and description in front matter, its instructions below). The agent sees the skills'
// names and descriptions and reads one when it fits; a message that names one with `$name` or `/skill:name` brings that
// skill's instructions along with it.
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { projectFolders, trusted } from '@superegotools/daemon'
import { quote } from './shared.ts'

export type Skill = {
  name: string
  description: string
  /** Its SKILL.md. */
  path: string
  /** Only when asked for by name: left out of what the agent is offered (`disable-model-invocation: true`). */
  manual: boolean
}

/** The front matter's plain keys: `key: value`, quoted or not, and `>`/`|` blocks of indented lines. */
export function frontMatter(source: string): { data: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)
  if (!match) return { data: {}, body: source }
  const data: Record<string, string> = {}
  const lines = match[1]!.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]!)
    if (!line) continue
    const [, key, raw] = line as unknown as [string, string, string]
    let value = raw.trim()
    if (/^[>|][+-]?$/.test(value)) {
      const block: string[] = []
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || lines[i + 1]!.trim() === '')) block.push(lines[++i]!.trim())
      value = value.startsWith('>') ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim()
    } else if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1)
    data[key] = value
  }
  return { data, body: source.slice(match[0].length) }
}

/** Told of a skill or a folder of them that's there and can't be read. */
type Problem = (problem: string) => void
/** What to catch reading `path` with: nothing there is no skill, anything else is told. */
const unread = (path: string, problem: Problem) => (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') problem(`Skills: ${path} can't be read: ${error.message}`)
}

/** The folders in a skills folder, each a skill's if it has a SKILL.md. */
const foldersIn = async (dir: string, problem: Problem) =>
  (await readdir(dir).catch(unread(dir, problem)) ?? []).filter((name) => !name.startsWith('.')).map((name) => join(dir, name))

/** The most a skill's front matter may take: what an `AGENTS.md` may. */
const FRONT_MATTER_MOST = 256 * 1024
const CHUNK = 8 * 1024

/** The start of a SKILL.md, to the end of its front matter: a list needs no more of it, however long the rest. */
async function headOf(path: string): Promise<string> {
  const file = await open(path)
  try {
    let head = Buffer.alloc(0)
    while (head.length < FRONT_MATTER_MOST) {
      const { bytesRead, buffer } = await file.read(Buffer.alloc(CHUNK), 0, CHUNK)
      head = Buffer.concat([head, buffer.subarray(0, bytesRead)])
      const text = head.toString()
      if (!bytesRead || !/^---\r?\n/.test(text) || /\n---[ \t]*\r?\n/.test(text)) return text
    }
    throw new Error(`its front matter doesn't end within ${FRONT_MATTER_MOST / 1024} KB`)
  } finally {
    await file.close()
  }
}

/**
 * The skills for work in `cwd`: its project's (none without it), in `.agents/skills` from there up to its top, nearest
 * first; then those in `dir` (`<dir>/<folder>/SKILL.md`); then those in `own` (each a skill's folder). By name, the first
 * of a name wins. A folder without a SKILL.md isn't one. The project's are only what no one but the user could have put
 * there, as its `AGENTS.md` files are (the daemon's project-files.ts). Read one at a time, however many there are.
 */
export async function listSkills(dir: string, own: string[] = [], cwd?: string, problem: Problem = console.error): Promise<Skill[]> {
  const folders: { folder: string; project?: true }[] = []
  for (const root of cwd ? projectFolders(cwd) : []) {
    const agents = join(root, '.agents')
    const found = await foldersIn(join(agents, 'skills'), problem)
    if (found.length && trusted(agents) && trusted(join(agents, 'skills'))) folders.push(...found.map((folder) => ({ folder, project: true as const })))
  }
  for (const folder of [...await foldersIn(dir, problem), ...own]) folders.push({ folder })
  const byName = new Map<string, Skill>()
  for (const { folder, project } of folders) {
    const path = join(folder, 'SKILL.md')
    // A regular file alone: opening a pipe waits for someone to write it.
    const info = await stat(path).catch(unread(path, problem))
    if (!info?.isFile() || (project && !(trusted(folder) && trusted(path)))) continue
    const head = await headOf(path).catch(unread(path, problem))
    if (head === undefined) continue
    const { data } = frontMatter(head)
    const name = (data.name || basename(folder)).trim()
    if (!/^[\w][\w.-]*$/.test(name) || byName.has(name)) continue
    byName.set(name, { name, description: data.description ?? '', path, manual: data['disable-model-invocation'] === 'true' })
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** What the agent is told about the skills it may use: each one's name, what it's for, and where to read it. */
export function skillsPrompt(skills: Skill[]): string | undefined {
  const offered = skills.filter((skill) => !skill.manual)
  if (!offered.length) return undefined
  return [
    'Skills are instructions for particular tasks. When a task matches a skill\'s description, read its file with the read tool before you start, and follow it. A skill\'s file may name other files next to it; paths in it are relative to its folder.',
    '',
    ...offered.map((skill) => `<skill name="${quote(skill.name)}" location="${quote(skill.path)}">${quote(skill.description.replace(/\s+/g, ' ').trim())}</skill>`),
  ].join('\n')
}

/**
 * The skills a message asks for by name, in the order it names them: `$name` or `/skill:name`, at the start of a word.
 * A name that is no skill is left alone (`$HOME`, a price).
 */
export function mentionedSkills(text: string, skills: Skill[]): Skill[] {
  const byName = new Map(skills.map((skill) => [skill.name, skill]))
  const found = new Map<string, Skill>()
  for (const match of text.matchAll(/(?<![^\s([{"'`])(?:\$|\/skill:)([\w][\w.-]*)/g)) {
    // A trailing full stop ends the sentence, not the name.
    const name = match[1]!.replace(/\.+$/, '')
    const skill = byName.get(name)
    if (skill && !found.has(name)) found.set(name, skill)
  }
  return [...found.values()]
}

/** A skill a message asked for, as the text that goes with it: its instructions whole, tagged with where they came from (see SENT). */
export async function skillBlock(skill: Skill): Promise<string> {
  const { body } = frontMatter(await readFile(skill.path, 'utf8'))
  return `<skill name="${quote(skill.name)}" location="${quote(skill.path)}">\nThe user asked for this skill. Follow its instructions; paths in it are relative to ${quote(dirname(skill.path))}.\n\n${body.trim()}\n</skill>`
}
