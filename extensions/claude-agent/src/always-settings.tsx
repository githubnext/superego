// Settings → Agents & Profiles → Claude Agent, last: the tool rules the user always allows on this machine, by folder,
// each to revoke. Asked for (the user's alone to see), and again whenever they change, from any window.
import { useEffect, useState } from 'react'
import { useDispatch, useMachines, useValue } from '@superegotools/app/ui'
import { Button } from '@superegotools/ui'
import { ALWAYS, ALWAYS_REVISION, REVOKE, type FolderRules } from './shared.ts'

export function AlwaysSettings({ machine }: { machine: string }) {
  const dispatch = useDispatch()
  // None from an older daemon, which can't list them.
  const revision = useValue<number>(useMachines().find((m) => m.id === machine), ALWAYS_REVISION)
  const [folders, setFolders] = useState<FolderRules[]>([])
  // Apart: listing them again clears its own failure, not what a Revoke said.
  const [listError, setListError] = useState<string>()
  const [revokeError, setRevokeError] = useState<string>()

  useEffect(() => {
    if (typeof revision !== 'number') return
    let live = true
    dispatch(ALWAYS, {}, { machine, source: 'settings' }).then(
      (said) => { if (live) { setFolders(said as FolderRules[]); setListError(undefined) } },
      (failed: Error) => { console.error('Listing what Claude Code may always do failed', failed); if (live) setListError(failed.message) })
    return () => { live = false }
  }, [machine, revision])

  const revoke = (folder: string, rule: string) => {
    setRevokeError(undefined)
    dispatch(REVOKE, { folder, rule }, { machine, source: 'settings' }).catch((failed: Error) => {
      console.error(`Revoking ${rule} in ${folder} failed`, failed)
      setRevokeError(failed.message)
    })
  }

  if (!folders.length && !listError && !revokeError) return null
  return (
    <div className="claude-agent-always">
      <h3 className="claude-agent-always__heading">Always allowed</h3>
      {folders.length > 0 && <p className="settings__note">A turn already running keeps a revoked permission until it ends, for messages you send meanwhile too.</p>}
      {folders.map(({ folder, rules }) => (
        <section key={folder} aria-label={folder}>
          <div className="claude-agent-settings__path superego-selectable">{folder}</div>
          <div className="settings-card">
            {rules.map((rule) => (
              <div key={rule} className="setting">
                <code className="setting__label claude-agent-always__rule superego-selectable">{rule}</code>
                <Button aria-label={`Revoke ${rule} in ${folder}`} onClick={() => revoke(folder, rule)}>Revoke</Button>
              </div>
            ))}
          </div>
        </section>
      ))}
      {listError && <p className="setting__error">{listError}</p>}
      {revokeError && <p className="setting__error">{revokeError}</p>}
    </div>
  )
}
