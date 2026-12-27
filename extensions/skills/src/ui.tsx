// skills, UI half: naming a skill as you type. `$` (or `/skill:`, or `/` opening the message) offers the thread's
// machine's skills in the composer, and a skill a message named shows as a chip under it (its instructions went along
// whole, see daemon.ts).
import { call, Chip, defineUiExtension, type Completion, type ComposerWhere } from '@superegotools/app/ui'
import { SparkleIcon } from '@superegotools/ui'
import { matchSkills, sentSkills, skillAt } from './names.ts'
import { about, LIST, type SkillInfo } from './shared.ts'

const CACHE_MS = 2_000

export default defineUiExtension({
  ...about,
  setup(superego) {
    /**
     * Skills for the current composer context, cached briefly while typing one word so growing queries filter in
     * memory while newly added skills on disk appear on the next completion.
     */
    let listed: { key: string; at: number; skills: Promise<SkillInfo[]> } | undefined
    const skillsFor = ({ machine, thread, cwd }: ComposerWhere, start: number) => {
      const trimmed = cwd.trim()
      const key = `${machine.id}\u0000${thread?.id ?? ''}\u0000${trimmed}\u0000${start}`
      const now = Date.now()
      if (!listed || listed.key !== key || now - listed.at > CACHE_MS) {
        const params = { ...(thread ? { thread: thread.id } : {}), ...(trimmed ? { cwd: trimmed } : {}) }
        listed = { key, at: now, skills: call<SkillInfo[]>(machine.id, LIST, params).catch(() => []) }
      }
      return listed.skills
    }

    superego.composer.complete({
      title: 'Skills',
      word: skillAt,
      async items(word, where): Promise<Completion[]> {
        // `/name` opening the message completes as `/skill:name`: a bare slash is more often a path.
        const trigger = word.trigger === '$' ? '$' : '/skill:'
        return matchSkills(await skillsFor(where, word.start), word.query)
          .map((skill) => ({ label: `${trigger}${skill.name}`, detail: skill.description, insert: `${trigger}${skill.name} ` }))
      },
    })
    superego.composer.sentWith({ read: sentSkills, component: Chips })
  },
})

/** The skills a message named, a chip each, like a file's. */
function Chips({ items }: { items: { name: string; path: string }[] }) {
  return items.map((skill) => (
    <Chip key={skill.name} title={skill.path} icon={<SparkleIcon size={13} weight="fill" color="var(--superego-accent)" aria-hidden />}>{skill.name}</Chip>
  ))
}
