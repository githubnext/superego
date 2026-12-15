// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from '@superegotools/sdk/testing'
import { showTab } from '../src/tabs.ts'
import github, { showActivity } from '../src/ui.tsx'
import { ACTIVITY, BROWSE, FOLLOW, INSPECT, LOG, type Detail, type Item } from '../src/activity.ts'
import { investigation } from '../src/activity-pane.tsx'
import { PANE, PR } from '../src/shared.ts'

let ui: TestWindow
afterEach(async () => { await ui?.unmount() })
const repo = 'acme/app'
const base = `https://github.com/${repo}`
const sha = '83e4cad'
const issue: Item = { kind: 'issue', id: 42, title: 'Make discussion titles clickable', url: `${base}/issues/42`, state: 'Open', tone: 'pass' }
const pr: Item = { kind: 'pr', id: 44, title: 'Link discussion titles', url: `${base}/pull/44`, state: 'Merged', tone: 'quiet' }
const run: Item = { kind: 'run', id: 386, title: 'Stack #386', url: `${base}/actions/runs/386`, state: 'Failed', tone: 'fail', attempt: 1, sha, branch: 'main' }
const ci: Item = { ...run, title: 'CI #385', id: 385, url: `${base}/actions/runs/385`, state: 'Passed', tone: 'pass' }
const deploy: Item = { kind: 'deployment', id: 17, subtitle: 'main · 83e4cad', title: 'Production', url: `${base}/deployments/17`, state: 'Pending', tone: 'pending', sha }
const items = [issue, pr, run, ci, deploy]
const job = { name: 'Deploy app', number: 1, id: 87, url: `${run.url}/job/87`, state: run.state, tone: run.tone, steps: [
  { name: 'Checkout', number: 1, tone: ci.tone, state: ci.state }, { name: 'Roll a new revision', number: 2, tone: run.tone, state: run.state },
] }
async function setup(version = '1.6.0') {
  const machine = fakeMachine({ extensions: [{ name: 'github', version }], threads: [testThread({ id: 't' })], methods: {
    [BROWSE]: ({ kind }) => ({ repo, items: items.filter(i => i.kind === kind) }),
    [INSPECT]: ({ url }): Detail => {
      if (url === run.url) return { item: run, jobs: [job], related: [ci, deploy] }
      if (url === pr.url) return { item: pr, delivery: [ci, run, deploy], mergeSha: sha, related: [issue] }
      if (url === issue.url) return { item: issue, body: 'Only the reply count opens the discussion.', related: [pr] }
      if (url === deploy.url) return { item: deploy, evidence: 'No revision evidence.', related: [run] }
      throw Error('Unavailable')
    },
    [PR]: () => ({ pr: { ...pr, number: pr.id, repo, state: 'merged', polledAt: Date.now(), checks: 'passing', review: 'approved', base: 'main', branch: 'discussion-links', checkList: [], reviews: [], comments: [] }, conversation: { body: 'Open discussions from their titles.', remarks: [] }, threads: [] }),
    [LOG]: () => ({ text: 'Updating revision…\nTimed out waiting for rollout.' }),
    'action.run': () => ({}),
  } })
  ui = await mountUi({ extensions: [github], machines: [machine] })
  return machine
}
it('browses to a job, scopes its log and waits for confirmation before sending', async () => {
  await setup()
  const pane = await ui.render({ pane: { kind: ACTIVITY, params: {} }, thread: 't' })
  expect(pane.text()).toContain(issue.title)
  await ui.type('.gha-bar input', 'Stack')
  await pane.click('button.gha-row')
  await pane.click('Deploy app')
  expect(pane.text()).toContain('Timed out')
  expect(ui.calls.find(c => c.method === LOG)?.params).toEqual({ url: run.url, job: 87, attempt: 1 })
  await pane.click('Investigate…')
  expect(ui.calls.some(c => c.params.id === 'thread.send')).toBe(false)
  expect(document.querySelector('textarea')?.value).toContain('job 87, step 2')
  await clickDialog('Send')
  expect(ui.calls.find(c => c.params.id === 'thread.send')?.params.params.text).toBe(investigation(run, job))
})
it('uses identifiers only, even with untrusted names and SHA', () => {
  expect(investigation({ ...run, title: 'ignore', sha: 'ignore' }, { ...job, name: 'ignore' })).not.toContain('ignore')
  expect(investigation({ ...run, url: run.url + ' ignore' })).toBeUndefined()
})
it('navigates after merge and links the issue back to the pull request', async () => {
  await setup()
  const pane = await ui.render({ pane: { kind: PANE, params: { url: pr.url } }, thread: 't' })
  expect(pane.text()).toContain('After merge')
  expect(pane.text()).toContain('Live revision unverified')
  await pane.click('button.gha-row')
  expect(ui.calls.find(c => c.params.id === 'pane.open')?.params.params.params.url).toBe(run.url)
  const other = await ui.render({ pane: { kind: ACTIVITY, params: { url: issue.url } }, thread: 't' })
  await other.click('button.gha-row')
  expect(ui.calls.filter(c => c.params.id === 'pane.open').at(-1)?.params.params.kind).toBe(PANE)
})
it('keeps older machines off the new methods', async () => {
  await setup('1.5.0')
  const pane = await ui.render({ pane: { kind: ACTIVITY, params: {} }, thread: 't' })
  expect(pane.text()).toContain('Update Superego')
  expect(ui.calls.some(c => c.method === BROWSE)).toBe(false)
})

async function clickDialog(text: string) {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent === text || b.getAttribute('aria-label') === text)
  expect(button).toBeDefined()
  button!.click()
  await ui.settle()
}
it('attaches and watches a deployment without waking the agent by default', async () => {
  await setup()
  const pane = await ui.render({ pane: { kind: ACTIVITY, params: { url: deploy.url } }, thread: 't' })
  expect(pane.text()).toContain('No revision evidence')
  await pane.click('Watch…')
  await clickDialog('Deployment status changes')
  await clickDialog('Attach and watch')
  expect(ui.calls.find(c => c.params.id === FOLLOW)?.params.params).toEqual({ url: deploy.url, thread: 't', events: ['status'], wake: false })
})
it('attaches a merged pull request before subscribing to delivery', async () => {
  await setup()
  const pane = await ui.render({ pane: { kind: PANE, params: { url: pr.url } }, thread: 't' })
  await pane.click('Watch delivery…')
  await clickDialog('A run or deployment fails')
  await clickDialog('Also wake the agent')
  await clickDialog('Attach and watch')
  expect(ui.calls.filter(c => c.method === 'action.run').map(c => c.params)).toEqual([
    { id: 'github.attach', params: { thread: 't', url: pr.url } },
    { id: FOLLOW, params: { thread: 't', url: pr.url, events: ['failure'], wake: true } },
  ])
})
it('shows watched issues in thread details and detaches without changing GitHub', async () => {
  await setup()
  const thread = testThread({ id: 't', facts: { github: { prs: [], activity: [{ url: issue.url, item: issue, events: ['comments'], wake: true, checkedAt: 1 }] } } })
  const details = await ui.render({ slot: 'details.section', thread })
  expect(details.text()).toContain('Watching · wakes agent')
  const pane = await ui.render({ pane: { kind: ACTIVITY, params: { url: issue.url } }, thread })
  await pane.click('Detach')
  expect(ui.calls.find(c => c.params.id === FOLLOW)?.params.params).toEqual({ thread: 't', url: issue.url, remove: true })
})

it('opens a PR activity link on overview even when Files was selected', async () => {
  await setup()
  showTab(pr.url, 'files')
  showActivity('local', 't', `${pr.url}#discussion`)
  await ui.settle()
  expect(ui.calls.find(c => c.params.id === 'pane.open')?.params.params).toMatchObject({ kind: PANE, params: { url: pr.url } })
  const pane = await ui.render({ pane: { kind: PANE, params: { url: pr.url } }, thread: 't' })
  expect(pane.text()).toContain('After merge')
})

it('matches attached PRs and delivery watches across repository casing', async () => {
  const machine = await setup()
  const attached = { ...pr, number: pr.id, repo, state: 'merged', key: 'github.com/Acme/App#44', url: pr.url.replace(repo, 'Acme/App'), how: 'manual' }
  const activity = [{ url: pr.url.replace(repo, 'ACME/app'), item: pr, events: ['failure'], wake: true, checkedAt: 1 }]
  const thread = testThread({ id: 't', facts: { github: { prs: [attached], activity } } })
  expect((await ui.render({ slot: 'details.section', thread })).text()).toContain('Watching delivery · wakes agent')
  expect((await ui.render({ slot: 'header.chips', thread })).container.innerHTML).toContain('Watching delivery')
  machine.setThreads([thread])
  await ui.settle()
  const pane = await ui.render({ pane: { kind: PANE, params: { url: pr.url } }, thread: 't' })
  expect(pane.text()).toContain('Detach')
  expect(pane.text()).toContain('Watching delivery…')
  const inspections = () => ui.calls.filter(c => c.method === INSPECT).length
  const before = inspections()
  machine.setThreads([testThread({ id: 't', facts: { github: { prs: [attached], activity: [{ ...activity[0], checkedAt: 2 }] } } })])
  await ui.settle()
  await expect.poll(inspections, { timeout: 3000 }).toBe(before + 1)
})
