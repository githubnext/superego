// The board's reads of a lead besides its board: what it asks the user, mentioned in the lead's message (a question of
// the board's, a lane's), what waits on the user (`lead.questions`), and each lane's last answer and branch (`lead.lanes`).
import { obj, str, type DaemonApi, type ThreadInfo, type WorktreeStatus } from 'superego'
import { BOARD_ASK, hasWork, LANE_ASK, LANES, QUESTIONS, type BoardAsk, type Lane, type Question, type Report } from './shared.ts'
import { isRemoteKey, linkTo } from './remote.ts'
import type { LaneAt } from './land.ts'

export type QueriesState = { reports?: Report[]; asks?: BoardAsk[] }

export type QueriesDeps<S extends QueriesState> = {
  superego: DaemonApi
  state: { get(leadId: string): Promise<S | undefined> }
  live(id: string, archived?: boolean): Promise<ThreadInfo | undefined>
  laneNow(leadId: string, thread: string, machine?: string): Promise<LaneAt>
  /** `id`, if it's one of this half's leads: else refused. */
  ownLead(id: string): Promise<string>
  answerOf(id: string): Promise<string | undefined>
  triedTree(t: ThreadInfo): Promise<WorktreeStatus | undefined>
  remotes: {
    remoteThreads(leadId: string): Promise<{ label: string; lanes: { key: string; lane: ThreadInfo | undefined }[] }[]>
    remoteLanes(leadId: string): Promise<Lane[]>
  }
}

export function registerQueries<S extends QueriesState>({
  superego, state, live, laneNow, ownLead, answerOf, triedTree, remotes,
}: QueriesDeps<S>) {
  // What the board asks, mentioned in a lead's message (the user talking it over in their own words): the agent is told
  // what it asks, its options and what it's about, and how to settle it. A decision pointed at is the Decisions extension's to say.
  const optionsLine = (options: BoardAsk['options']) => options.map((o, i) => `${i + 1}. ${o.label}${o.description ? ` (${o.description})` : ''}`).join('; ')
  superego.mention(BOARD_ASK, async ({ id, thread }) => {
    const asked = (await state.get(thread.id))?.asks?.find((a) => a.id === id)
    if (!asked) return undefined
    return `${JSON.stringify(asked.question)}, asked with board_ask${asked.about.length ? `, about ${asked.about.map((a) => JSON.stringify(a)).join(', ')}` : ''}. ` +
      `Options: ${optionsLine(asked.options)}. ` +
      (asked.answer ? `Answered: ${JSON.stringify(asked.answer.text)}.` : `Open: once settled with the user, board_close it (id: ${JSON.stringify(id)}) with what was decided.`)
  }, { noun: 'question on your board' })
  superego.mention(LANE_ASK, async ({ id, thread }) => {
    // A lane there's by its key, `<machine's daemon id>/<thread>` (`remoteKey`), as the board mentions it: a thread
    // id has no slash, so the last one splits it.
    const slash = id.lastIndexOf('/')
    const asking = slash < 0
      ? await live(id).then((lane) => lane?.parent === thread.id ? { lane, name: linkTo(lane) } : undefined)
      : await laneNow(thread.id, id.slice(slash + 1), id.slice(0, slash)).then(({ lane, name }) => ({ lane, name }), (error: unknown) => {
        // Gone, or its machine away: not mentioned, as a lane here that's gone isn't; said on the console.
        console.error(`lead: reading the lane ${id} mentioned in ${thread.id} failed:`, error)
        return undefined
      })
    if (!asking || asking.lane.status.state !== 'blocked') return undefined
    const { lane, name } = asking
    return `${name} (id ${lane.id}) waits on the user${lane.status.msg ? `: ${JSON.stringify(lane.status.msg)}` : ''}. ` +
      'It is answered on the board, or in the lane; what you agree on, the user picks there.'
  }, { noun: "lane's question" })
  superego.method(QUESTIONS, async ({ id }): Promise<Question[]> => {
    await ownLead(id)
    const asks = (t: ThreadInfo) => !t.archived && t.status.state === 'blocked' && t.status.kind !== 'auth'
    const lanes = (await superego.threads.list()).filter((t) => t.parent === id && asks(t))
    const label = (t: ThreadInfo) => t.status.msg?.split('\n')[0] ?? 'Waiting on you'
    const there = (await remotes.remoteThreads(id)).flatMap(({ label: on, lanes }) => lanes.flatMap(({ key, lane }) => lane && asks(lane)
      ? [{ kind: LANE_ASK, id: key, label: label(lane), detail: `${lane.title} on ${on}` } satisfies Question]
      : []))
    return [
      ...((await state.get(id))?.asks ?? []).filter((a) => !a.answer).map((a): Question => ({ kind: BOARD_ASK, id: a.id, label: a.question, detail: a.options.map((o) => o.label).join(' · ') })),
      ...lanes.map((t): Question => ({ kind: LANE_ASK, id: t.id, label: label(t), detail: t.title })),
      ...there,
    ]
  }, { params: obj({ id: str() }) })

  // Each lane's last answer in a line, and whether its branch is merged; reported lanes' too, archived or not.
  superego.method(LANES, async ({ id }): Promise<Lane[]> => {
    await ownLead(id)
    const lanes = (await superego.threads.list()).filter((t) => t.parent === id)
    // A lane there's report (archived there) is drawn with its lanes there.
    const gone = ((await state.get(id))?.reports ?? []).filter((r) => r.branch && !isRemoteKey(r.id) && !lanes.some((l) => l.id === r.id))
    const archived = (await Promise.all(gone.map((r) => superego.threads.get(r.id).catch((error: unknown) => {
      console.error(`lead: reading lane ${r.id} failed:`, error)
      return undefined
    })))).filter((t) => t !== undefined)
    const here = await Promise.all([...lanes, ...archived].map(async (lane): Promise<Lane> => {
      const answer = lane.archived ? undefined : await answerOf(lane.id)
      const tree = await triedTree(lane)
      return {
        id: lane.id, answer: answer?.split('\n').find((l) => l.trim())?.slice(0, 160) ?? null,
        work: tree ? hasWork(tree) : null, merged: tree ? tree.merged : null,
      }
    }))
    return [...here, ...await remotes.remoteLanes(id)]
  }, { params: obj({ id: str() }) })
}
