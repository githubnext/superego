"""Run from repository root. Generate one disposable Lead module, never patch the working copy."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

variant = sys.argv[1]
assert variant in ('A', 'B', 'C', 'D')
old = variant in ('A', 'C')
lead = Path('profiles/lead/lead.ts')
source = subprocess.check_output(['git', 'show', f'{sys.argv[2]}:{lead}'], text=True) if old else lead.read_text()


def change(before, after):
    global source
    assert source.count(before) == 1, before
    source = source.replace(before, after)


# Keep ownership IO and effect order in the host. One selection for the tick,
# and (D only) another under the writer lock. No selector repeats an effect.
if variant in ('C', 'D'):
    marker = '      async function tickRemote('
    change(marker, '''      function disposition(present: boolean, status?: string) {
        const rules = [
          function missing() { if (!status) return 'gone' },
          function busy() { if (status === 'working' || status === 'blocked') return 'wait' },
          function available() { if (present) return 'deliver' },
        ]
        for (const select of rules) {
          const result = select()
          if (result) return result
        }
        return 'wait'
      }
''' + marker)
    change("held && now !== 'working' && now !== 'blocked'", "disposition(Boolean(held), now) === 'deliver' && held")
    if old:
        change("if (lane && (lane.status.state === 'working' || lane.status.state === 'blocked')) continue\n          await state.update(leadThread.id, (s) => ({ ...s, held:",
               "if (disposition(true, lane?.status.state) === 'wait') continue\n          await state.update(leadThread.id, (s) => ({ ...s, held:")
    else:
        change("lane && lane.status.state !== 'working' && lane.status.state !== 'blocked') await deliver", "disposition(true, lane?.status.state) === 'deliver') await deliver")
        change('''            if (isRemoteKey(key) && (!s.remote?.[key] || s.remote[key].taken || s.remote[key].archived)) return s
            if (pending && !pending.retry) return s
            if (!note || note.revision !== snapshot.revision) return s''', '''            const rules = [
              function notOwned() { if (isRemoteKey(key) && (!s.remote?.[key] || s.remote[key].taken || s.remote[key].archived)) return 'wait' },
              function unresolved() { if (pending && !pending.retry) return 'wait' },
              function stale() { if (!note || note.revision !== snapshot.revision) return 'wait' },
              function eligible() { return 'claim' },
            ]
            let decision = 'wait'
            for (const select of rules) {
              const result = select()
              if (result) { decision = result; break }
            }
            if (!note || decision !== 'claim') return s''')

if os.getenv('MUTATE') == 'stale':
    assert not old
    if variant == 'B':
        change('!note || note.revision !== snapshot.revision', '!note')
    else:
        change("              function eligible() { return 'claim' },\n", '')
        change('              function stale()', "              function eligible() { return 'claim' },\n              function stale()")

if os.getenv('MUTATE') == 'receipt':
    # Simulate a missing receipt being treated like proven non-dispatch.
    change('if (!dispatched) await keep', 'if (true) await keep')

with tempfile.NamedTemporaryFile(dir=lead.parent, suffix='.ts', mode='w') as module:
    module.write(source)
    module.flush()
    env = dict(os.environ, HELD_TRIAL=variant, HELD_SOURCE=module.name)
    sys.exit(subprocess.call(['pnpm', 'test', '--force', 'profiles/lead/test/held.test.ts', *sys.argv[3:]], env=env))
