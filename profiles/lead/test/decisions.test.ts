// Lead's board, the decisions and questions on it, in a real daemon and a window (./harness.ts): decisions answered by
// number (with undo) or in words, lanes' own questions, mentions, keys and focus, and who may answer.
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import mentions from '@superegotools/mentions/daemon'
import { BOARD, LANES, PANE, type Board } from '../shared.ts'
import { leadTest } from './harness.ts'

const t = leadTest()
const { up, said, showBoard } = t

it('draws the plan as a graph, a decision on the lane it is about, answered by number (with undo) or in words', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_plan', { title: 'Colony polish', summary: 'Wave 1 is under way.', waves: [
      { title: 'Groundwork', lanes: [{ ref: 'Save format', landed: { sha: 'a6d7c0f4e5' } }, { ref: 'Tiles', landed: { sha: 'e5ac9b73' } }] },
      { title: 'Feel', lanes: ['Ranger feel', 'Sound'] },
      { lanes: [{ ref: 'Ship', kind: 'gate' }] },
    ] }),
    callTool('board_ask', { question: 'Worth a sprite?', options: ['Own sprite', { label: 'Keep the pill', description: 'as now' }], about: ['Ranger feel'] }),
    callTool('board_ask', { question: 'Ship the lookbook?', options: ['Yes', 'No'] }),
    say('On the board.'),
    say('Noted.'), say('Noted.'),
  ])
  const lead = await t.daemon!.thread('Plan it', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2 && Boolean(b.plan), 'the plan and decisions')
  const [sprite, ship] = watched.value.decisions

  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await t.window!.until(() => pane.text().includes('Worth a sprite?'), 'the decision on the board')
  expect(pane.text()).toContain('Colony polish')
  expect(pane.text()).toContain('2 need you')
  // The landed wave folded into a row on main (space opens it), Now, then the plan: Ranger feel asking, with its
  // options; Sound; the gate after them, waiting on your OK.
  const keys = [...pane.container.querySelectorAll('.lead-board__metro > [data-key], .lead-board__now')].map((r) => r.getAttribute('data-key') ?? 'now')
  expect(keys).toEqual(['wave:0', 'now', 'lane:Ranger feel', 'lane:Sound', 'lane:Ship'])
  const landed = pane.find('[data-key="wave:0"]')!
  expect(landed.textContent).toContain('Groundwork · 2 landed')
  expect(landed.textContent).toContain('a6d7c0f4 e5ac9b73')
  const ranger = () => pane.find('[data-key="lane:Ranger feel"]')!
  expect(ranger().className).toContain('is-ask')
  expect(ranger().textContent).toContain('Keep the pill')
  expect(pane.find('[data-key="lane:Ship"]')!.textContent).toContain('your OK')
  const shipRow = () => pane.find('[data-key="lane:Ship"]')!
  expect(shipRow().textContent).not.toContain('waits on')
  shipRow().click()
  await t.window!.until(() => shipRow().textContent!.includes('waits on Ranger feel and Sound'), 'gate dependencies on demand')
  pane.find('.lead-board__row.is-loose')!.click()
  // The one about no lane, above the graph; the wires drawn between them.
  expect(pane.find('.lead-board__row.is-loose')!.textContent).toContain('Ship the lookbook?')
  // The wires drawn between them (happy-dom lays nothing out: every node at one spot, so the dashed ones, with no room
  // for a dash, are left out).
  await t.window!.until(() => Boolean(pane.find('.lead-board__chip.is-now') && pane.find('.lead-board__wire.is-past')), 'the wires')
  pane.find('.lead-board')!.focus()
  await t.window!.key('j')
  await t.window!.key(' ')
  await t.window!.until(() => landed.querySelector('.lead-board__commits')?.textContent?.includes('Tiles') ?? false, 'the wave opened')

  // n goes to the next question; 1 picks, z takes it back: nothing goes.
  await t.window!.key('n')
  await t.window!.key('1')
  expect(pane.text()).toContain('Sending “Own sprite”')
  await t.window!.key('z')
  expect(pane.text()).not.toContain('Sending')
  expect(t.undo.waiting()).toBe(0)
  // 2 picks, and it goes once the undo's time is up: answered under its lane.
  await t.window!.key('2')
  expect(pane.text()).toContain('Sending “Keep the pill”')
  t.undo.due()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `Decision ${sprite!.id}: Worth a sprite?\\n→ Keep the pill`)) > 0, 'the lead told')
  expect(await said(lead.id, '→ Own sprite')).toBe(0)
  await watched.until((b) => b.decisions[0]?.answer?.text === 'Keep the pill', 'answered on the board')
  await t.window!.until(() => pane.text().includes('1 needs you'), 'one left open')
  expect(ranger().className).not.toContain('is-ask')
  expect(ranger().textContent).toContain('✓ You decided Keep the pill')
  expect(pane.text()).toContain('Answered')

  // n goes to the other; r answers in words.
  await t.window!.key('n')
  await t.window!.key('r')
  await t.window!.type('.lead-board__reply', 'Not yet')
  await t.window!.key('enter')
  t.undo.due()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `Decision ${ship!.id}: Ship the lookbook?\\n→ Not yet`)) > 0, 'the words sent')

  // Nothing needs you now; Answered unfolds, x dismisses.
  await t.window!.until(() => !pane.find('.lead-board__needs'), 'nothing open')
  await expect(t.daemon!.dispatch('lead.decide', { id: lead.id, decision: sprite!.id, text: 'Own sprite' })).rejects.toThrow('already answered')
  await pane.click('[data-key="section:answered"]')
  await t.window!.until(() => pane.text().includes('→ Keep the pill') && pane.text().includes('→ Not yet'), 'unfolded')
  await t.window!.key('j')
  await t.window!.key('d')
  await watched.until((b) => b.decisions.length === 1, 'dismissed')
  expect(watched.value.decisions[0]!.id).toBe(ship!.id)
}, 30_000)

it('keeps the plan and decisions across a restart, and lets the lead close one', async () => {
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Migrate v2 saves?', options: ['Yes', 'No'] }), say('Asked.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  let watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const { id } = watched.value.decisions[0]!
  await t.daemon!.restart({ model: [callTool('board_close', { id, note: 'Settled in chat: wipe' }), say('Closed.')] })
  watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision after the restart')
  await t.daemon!.send(lead.id, 'Close it')
  await watched.until((b) => b.decisions[0]?.answer?.by === 'lead', 'closed')
  expect(watched.value.decisions[0]!.answer!.text).toBe('Settled in chat: wipe')
}, 30_000)

it("answers a lane's own question on the board, and tells the lead", async () => {
  await up({ tickMs: 100 }, [callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }), say('Ok.'), say('Ok.')])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const save = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  await t.window!.until(() => pane.text().includes('Keep v2 saves loadable?'), "the lane's question on the board", 10_000)
  // The row's own glyph, and the lane named without one of its own.
  const asking = () => [...pane.container.querySelectorAll('.lead-board__row.is-ask')].find((row) => row.textContent?.includes('Keep v2 saves loadable?'))
  await t.window!.until(() => asking()?.textContent?.includes('Save v3') ?? false, 'the lane named')
  expect(asking()!.querySelectorAll('.superego-status')).toHaveLength(1)
  pane.find('.lead-board')!.focus()
  await t.window!.key('2')
  t.undo.due()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, '→ Wipe')) > 0, 'the lead told')
  expect(await t.daemon!.transcript(lead.id)).toContain(`On the board, the user answered [Save v3](thread:${save.id}): Keep v2 saves loadable?`)
  await t.daemon!.waitFor(save, async () => (await t.daemon!.toolCalls(save)).some((c) => c.name === 'ask_user' && c.result?.text.includes('Wipe')), 'the lane answered')
  await t.window!.until(() => !pane.text().includes('Keep v2 saves loadable?'), 'the question gone')
}, 30_000)

it('takes the focus as the window goes to its pane, so keys work at once', async () => {
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Worth a sprite?', options: ['Yes', 'No'] }), say('Asked.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await t.window!.until(() => document.activeElement?.classList.contains('lead-board') ?? false, 'the board focused')
  await t.window!.key('1')
  expect(t.window!.window!.text()).toContain('Sending “Yes”')
  await t.window!.key('z')
  expect(t.undo.waiting()).toBe(0)
  // Esc goes back to the message box.
  await t.window!.key('escape')
  await t.window!.until(() => document.activeElement?.matches('.composer textarea') ?? false, 'the message box focused')
}, 20_000)

it('shows each question in its thread: where the lead asked it, the lane asking, the lane a decision is about', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Ship the lookbook?', options: ['Yes', 'No'] }),
    callTool('board_ask', { question: 'Worth a sprite?', options: ['Yes', 'No'], about: ['Save v3'] }),
    say('Asked.'),
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
    say('Ok.'), say('Ok.'), say('Ok.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 2, 'the decisions')
  const [ship] = watched.value.decisions
  const asked = (await t.daemon!.toolCalls(lead)).find((c) => c.name === 'board_ask')!
  expect(ship!.call).toBe(asked.id)
  const save = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })

  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes(text))
  const title = () => $('.thread__title')?.textContent
  await t.window!.until(() => Boolean(row('Keep v2 saves loadable?') && row('Worth a sprite?')), 'the questions on the board', 10_000)

  // The one about nothing: o shows where the lead asked it, in the lead's own thread, lit.
  await t.window!.until(() => document.activeElement?.classList.contains('lead-board') ?? false, 'the board focused')
  expect(document.querySelector('.lead-board__row.is-cursor')?.textContent).toContain('Ship the lookbook?')
  await t.window!.key('o')
  await t.window!.until(() => Boolean($('.thread__scroll .is-revealed')), "the lead's call lit")
  expect(title()).toBe('Lead')

  // The lane's own question, by its button: the lane, at its question.
  row('Keep v2 saves loadable?')!.querySelector<HTMLElement>('.lead-board__context')!.click()
  await t.window!.until(() => title() === 'Save v3', 'the lane shown')
  await t.window!.until(() => Boolean($('.thread__scroll [data-ask].is-revealed')), 'its question lit')

  // A decision about the lane (drawn above the graph, the lane asking its own): the lane.
  await t.window!.select({ thread: lead.id })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  await t.window!.until(() => Boolean(row('Worth a sprite?')), 'the board again')
  expect(title()).toBe('Lead')
  row('Worth a sprite?')!.querySelector<HTMLElement>('.lead-board__context')!.click()
  await t.window!.until(() => title() === 'Save v3', 'the lane it is about')

  // A lane's title: a click, read-only in a pane beside the board; ⌘-click, in full.
  await t.window!.select({ thread: lead.id })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const link = () => [...document.querySelectorAll<HTMLElement>('.lead-board__title.is-link')].find((a) => a.textContent === 'Save v3')
  await t.window!.until(() => Boolean(link()), 'the lane linked')
  link()!.click()
  await t.window!.until(() => Boolean($('.thread-pane__open')), 'the lane beside, read-only')
  expect(title()).toBe('Lead')
  link()!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
  await t.window!.until(() => title() === 'Save v3', 'the lane in full')
}, 30_000)

it('answers in words through Other…, and mentions a question in the message box for the lead to read', async () => {
  await up({ tickMs: 100 }, [
    callTool('board_ask', { question: 'Ship the lookbook?', options: ['Yes', 'No'] }), say('Asked.'),
    callTool('ask_user', { question: 'Keep v2 saves loadable?', options: ['Migrate', 'Wipe'] }),
    say('Noted.'), say('Ok.'), say('Ok.'), say('Ok.'),
  ], [mentions])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const { id } = watched.value.decisions[0]!
  const save = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Save v3', prompt: 'Do the save format' })

  await showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
  const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes(text))
  await t.window!.until(() => Boolean(row('Ship the lookbook?') && row('Keep v2 saves loadable?')), 'both questions', 10_000)
  // Other… last on each, with the next number.
  expect([...row('Ship the lookbook?')!.querySelectorAll('.lead-board__options button')].map((b) => b.textContent)).toEqual(['1Yes', '2No', '3Other…'])
  expect(row('Keep v2 saves loadable?')!.querySelector('.lead-board__other')?.textContent).toBe('3Other…')

  // Mention puts a decision in the lead's message box, which takes the keyboard; m does a lane's question.
  const box = () => $('.composer textarea') as HTMLTextAreaElement | null
  row('Ship the lookbook?')!.querySelector<HTMLElement>('.lead-board__mention')!.click()
  await t.window!.until(() => box()?.value.includes(`@decision:${id}`) ?? false, 'the decision mentioned')
  expect(document.activeElement).toBe(box())
  $('.lead-board')!.focus()
  await t.window!.key('n')
  expect($('.lead-board__row.is-cursor')?.textContent).toContain('Keep v2 saves loadable?')
  await t.window!.key('m')
  await t.window!.until(() => box()?.value.includes(`@lane-ask:${save.id}`) ?? false, "the lane's question mentioned")
  expect(box()!.value).toBe(`@decision:${id} @lane-ask:${save.id} `)
  expect(document.activeElement).toBe(box())

  // 3, the number after the options, opens a field for an answer in words; Esc lets it go.
  $('.lead-board')!.focus()
  await t.window!.key('n')
  expect($('.lead-board__row.is-cursor')?.textContent).toContain('Ship the lookbook?')
  await t.window!.key('3')
  await t.window!.until(() => Boolean($('.lead-board__reply')), 'the field')
  await t.window!.key('escape')
  await t.window!.until(() => !$('.lead-board__reply'), 'let go')
  // Other… clicked, then sent with ⏎: the lead hears it as the decision's answer.
  row('Ship the lookbook?')!.querySelector<HTMLElement>('.lead-board__other')!.click()
  await t.window!.until(() => Boolean($('.lead-board__reply')), 'the field again')
  await t.window!.type('.lead-board__reply', 'Next week, after the review')
  await t.window!.key('enter')
  t.undo.due()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `Decision ${id}: Ship the lookbook?\\n→ Next week, after the review`)) > 0, 'the lead told', 10_000)

  // Sent, the lead is told what each names: the question, its options, and how to settle it.
  await t.daemon!.send(lead.id, `About @decision:${id} and @lane-ask:${save.id}: let's talk`)
  await t.daemon!.waitFor(lead.id, async () => (await t.daemon!.transcript(lead.id)).includes('decision on your board'), 'the mentions read', 10_000)
  const transcript = await t.daemon!.transcript(lead.id)
  expect(transcript).toContain('Ship the lookbook?')
  expect(transcript).toContain('Options: 1. Yes; 2. No')
  expect(transcript).toContain(`lane's question`)
  expect(transcript).toContain('Keep v2 saves loadable?')
}, 40_000)

it("reaches only its own leads' boards, and answers decisions for the user only from the window", async () => {
  await up({ tickMs: 100 }, [callTool('board_ask', { question: 'Worth a sprite?', options: ['Yes', 'No'] }), say('Asked.')])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => b.decisions.length === 1, 'the decision')
  const other = await t.daemon!.call<ThreadInfo>('thread.start', { noProfile: true, title: 'Other' })
  await expect(t.daemon!.call(LANES, { id: other.id })).rejects.toMatchObject({ kind: 'not_found' })
  for (const [action, params] of [['lead.dismiss', {}], ['lead.clear', {}], ['lead.clearLanded', { lanes: [{ title: 'x' }] }], ['lead.dropNote', { lane: 'x', revision: 'old' }], ['lead.relay', { lane: 'x', question: 'q', text: 'a' }]] as const) {
    await expect(t.daemon!.dispatch(action, { id: other.id, ...params })).rejects.toMatchObject({ kind: 'not_found' })
  }
  const decision = watched.value.decisions[0]!.id
  await expect(t.daemon!.dispatch('lead.decide', { id: other.id, decision, text: 'Yes' })).rejects.toMatchObject({ kind: 'not_found' })
  // Not from a thread's shell: the command line can't run it.
  const actions = await t.daemon!.call<{ id: string; expose?: string[] }[]>('action.list', {})
  expect(actions.find((a) => a.id === 'lead.decide')?.expose).toEqual(['ui'])
  await t.daemon!.dispatch('lead.decide', { id: lead.id, decision, text: 'Yes' })
  await watched.until((b) => b.decisions[0]?.answer?.text === 'Yes', 'answered')
}, 20_000)

it("draws a gate's long question as Markdown, clamped, and each option's description under its label", async () => {
  const question = 'Final batch status:\n- **`site`**: green (`npm test`), ready to merge & push.\n- **Security flag:** `marked@4.0.10` is EOL.\n\nHow should we announce it?'
  await up({ tickMs: 100 }, [
    callTool('board_plan', { waves: [{ lanes: [{ ref: 'Announce it', kind: 'gate' }] }] }),
    callTool('board_ask', {
      question, about: ['Announce it'],
      options: [
        { label: 'Announce on the blog, Mastodon and the newsletter, & upgrade marked first', description: 'Merge & deploy the site (CI) + the docs, AND upgrade marked from 4.0.10 to 4.0.12' },
        { label: 'Announce as-is & stop', description: 'Just merge & deploy as they are' },
      ],
    }),
    say('Asked.'),
  ])
  const lead = await t.daemon!.thread('Ask', { title: 'Lead' })
  const pane = await (await showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const gate = () => pane.find('[data-key="lane:Announce it"]')
  await t.window!.until(() => Boolean(gate()?.querySelector('.lead-board__options')), 'the gate asking')
  // The question as Markdown (bold, code, a list), clamped to a few lines: never its raw asterisks and backticks.
  const words = gate()!.querySelector('.lead-board__words')!
  expect(words.querySelector('.md--clamped')).not.toBeNull()
  expect(words.querySelector('strong code')?.textContent).toBe('site')
  expect(words.querySelectorAll('li')).toHaveLength(2)
  expect(words.textContent).not.toContain('**')
  expect(words.textContent).not.toContain('`')
  // Each option: its number, then its label with its description under it, in a column of their own.
  const options = [...gate()!.querySelectorAll('.lead-board__options button:not(.lead-board__other)')]
  expect(options.map((o) => [...o.querySelector('.lead-board__option')!.children].map((c) => c.className))).toEqual([
    ['lead-board__label', 'lead-board__desc'], ['lead-board__label', 'lead-board__desc'],
  ])
  expect(options[0]!.querySelector('.lead-board__desc')!.textContent).toBe('Merge & deploy the site (CI) + the docs, AND upgrade marked from 4.0.10 to 4.0.12')
}, 20_000)
