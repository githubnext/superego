// The core's commands table (core.ts): what help lists and what runs agree, word for word.
import { expect, it } from 'vitest'
import { coreCommands, coreGroups } from '../src/core.ts'
import { commandNames } from '../src/usage.ts'

const commands = () => { const { before, after } = coreGroups('superego', 'Superego'); return [...before, ...after].flat() }
const firstWord = (use: string) => use.split(' ')[0]!

it("lists each command's help under its own name", () => {
  for (const command of commands().filter((c) => c.name)) {
    expect(command.help.map((entry) => firstWord(entry.use)), command.name).toEqual(command.help.map(() => command.name))
  }
})

it('runs every command its help names', () => {
  const named = coreCommands()
  // Help alone: no command (a folder), a flag, or more of a command named before it.
  for (const command of commands().filter((c) => !c.name)) {
    for (const entry of command.help) expect(/^[[-]/.test(entry.use) || named.has(firstWord(entry.use)), entry.use).toBe(true)
  }
  // `do` and `call` alone run before the options are parsed (cli.ts).
  expect([...named.values()].filter((c) => !c.run).map((c) => c.name)).toEqual(['do', 'call'])
  expect(named.get('ls')?.name).toBe('threads')
  expect(named.get('new')?.name).toBe('start')
  expect(commandNames([])).toEqual(new Set(named.keys()))
})
