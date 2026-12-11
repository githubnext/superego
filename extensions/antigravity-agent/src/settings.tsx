// Settings → Agents & Profiles → Antigravity, under its settings: `agy` on this machine as last looked at (where it is, its version, whether
// it's signed in, the models its plan offers and, once a thread has run, the plan's name), looked at again as it's shown.
// Not signed in, how to: `agy acp --login`, in a terminal beside a thread on that machine (the one shown, else its
// newest), which Superego opens and leaves to the user. Not installed, how to install it. Superego never signs in for them.
import { useEffect, useState } from 'react'
import { useAllThreads, useDispatch, useMachines, useSelection, useValue, type SettingsComponentProps } from '@superegotools/app/ui'
import { Button } from '@superegotools/ui'
import { about, CHECK, KEPT, signedIn, TERMINAL, type AgyCheck, type AgyInstalled, type Kept } from './shared.ts'

export const INSTALL = 'curl -fsSL https://antigravity.google/cli/install.sh | bash'

/** The models a signed-in `agy` offers, in a line: "Gemini 4 Neon, Gemini 4 Hydrogen". */
const modelsLine = (found: AgyInstalled) => found.models.map((m) => m.label).join(', ')

export function AntigravitySection({ target, section }: SettingsComponentProps) {
  const dispatch = useDispatch()
  const { selection, select } = useSelection()
  const machine = useMachines().find((m) => m.id === target)
  const threads = useAllThreads()[target]
  const found = section.data as AgyCheck | null | undefined
  const [problem, setProblem] = useState<string>()
  const [looking, setLooking] = useState(false)

  const look = () => {
    setLooking(true)
    setProblem(undefined)
    dispatch(CHECK, {}, { machine: target, source: 'settings' }).then(
      () => setLooking(false),
      (error: Error) => { console.error('Looking at Antigravity failed', error); setProblem(error.message); setLooking(false) })
  }
  // Looked at again as it's shown: signed in since, say.
  useEffect(look, [target])

  const live = threads?.filter((t) => !t.archived && !t.hidden).sort((a, b) => b.activeAt - a.activeAt) ?? []
  // Where its terminal opens: beside the thread shown when it's on this machine, else this machine's newest.
  const host = selection?.machine === target ? selection.thread : live[0]?.id
  // The plan, as Antigravity named it to this machine's latest thread on it.
  const latest = live.find((t) => t.agent?.kind === about.name)?.id
  const tier = useValue<Kept>(latest ? machine : undefined, KEPT, { scope: latest })?.tier
  const terminal = () => {
    if (!host) return
    setProblem(undefined)
    dispatch(TERMINAL, { thread: host }, { machine: target, source: 'settings' }).then(
      () => select({ machine: target, thread: host }),
      (error: Error) => { console.error('Opening agy acp --login in a terminal failed', error); setProblem(error.message) })
  }

  if (found === undefined || found === null) return <p className="settings__note">{problem ?? 'Looking for Antigravity…'}</p>
  return (
    <div className="antigravity-agent-settings">
      {!found.installed
        ? <>
          <p className="settings__note">Antigravity's agy isn't installed here. Install it in a terminal:</p>
          <pre className="antigravity-agent-settings__install superego-selectable">{INSTALL}</pre>
          <p className="settings__note">Or see antigravity.google/product/antigravity-cli.</p>
        </>
        : <>
          <div className="settings-card">
            <div className="setting">
              <div className="setting__label">
                <div>agy{found.version ? ` ${found.version}` : ''}</div>
                <div className="antigravity-agent-settings__path superego-selectable">{found.path}</div>
              </div>
              <div className={`setting__control ${found.loggedIn ? '' : 'antigravity-agent-settings__out'}`}>{signedIn(found)}</div>
            </div>
            {found.loggedIn && (found.models.length > 0 || tier) && (
              <div className="setting">
                <div className="setting__label">
                  <div>{tier ?? 'Models'}</div>
                  {found.models.length > 0 && <div className="antigravity-agent-settings__models">{modelsLine(found)}</div>}
                </div>
              </div>
            )}
          </div>
          {!found.loggedIn && <p className="settings__note">Run <code>agy acp --login</code> (or <code>agy</code>) in a terminal.</p>}
        </>}
      <div className="antigravity-agent-settings__buttons">
        {found.installed && !found.loggedIn && (
          <Button onClick={terminal} disabled={!host} title={host ? undefined : 'Start a thread on this machine first: the terminal opens in one of its panes'}>Open a terminal</Button>
        )}
        <Button onClick={look} disabled={looking}>{looking ? 'Looking…' : 'Check again'}</Button>
      </div>
      {problem && <p className="setting__error">{problem}</p>}
      <p className="settings__note">Antigravity runs under Google's terms for it. On a personal Google Account, check its telemetry preference in agy.</p>
    </div>
  )
}
