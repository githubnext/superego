// The smoke's areas (test/smoke.sh <area…>, all of them without): in the order they run, what each needs run before it,
// and the app's sources that only it covers, for `pnpm check:diff` (../../../scripts/check-diff.ts) to pick them by.
//
// Phase "first" runs smoke/<name>.mjs in one app process, each taking up what the ones before left (smoke.mjs); "reopen"
// is a second app process on the same daemon, "generation" a third against a daemon of another protocol generation;
// "beside" runs next to them on the build alone (author-test.sh, oauth.sh).
//
// `node test/smoke/areas.mjs [area…]` prints the areas to run for those asked: with what they need, in order.
import { realpathSync } from 'node:fs'

/** @type {{ name: string, phase: 'first' | 'reopen' | 'generation' | 'owner' | 'beside', needs?: string[], paths?: string[] }[]} */
export const AREAS = [
  // The first thread on a fresh home: setup done, the home a project, a thread answered. What every area after it stands on.
  { name: 'threads', phase: 'first', paths: ['packages/app/src/renderer/composer', 'packages/app/src/renderer/transcript', 'packages/app/src/renderer/waiting', 'packages/app/src/renderer/AllThreads', 'packages/app/src/renderer/thread-'] },
  { name: 'profile', phase: 'first', needs: ['threads'], paths: ['packages/app/src/main/profile-'] },
  { name: 'images', phase: 'first', needs: ['threads'], paths: ['packages/app/src/renderer/image', 'packages/app/src/renderer/lightbox', 'packages/app/src/renderer/attachments'] },
  { name: 'layout', phase: 'first', needs: ['threads'], paths: ['packages/app/src/renderer/layout-text', 'packages/app/src/renderer/placement', 'packages/app/src/renderer/pane-layout', 'packages/app/src/shared/sidebar-width', 'packages/app/src/renderer/NewThread', 'packages/app/src/shared/layout.ts', 'packages/app/src/main/layout-file.ts'] },
  { name: 'panes', phase: 'first', needs: ['threads'], paths: ['packages/app/src/renderer/pane', 'packages/app/src/renderer/minimized-panes', 'packages/app/src/renderer/diff', 'packages/app/src/renderer/file-editor', 'packages/app/src/renderer/text-editor', 'packages/app/src/renderer/live-markdown', 'packages/app/src/renderer/Markdown', 'packages/app/src/renderer/markdown-'] },
  { name: 'browser', phase: 'first', needs: ['threads'], paths: ['packages/app/src/renderer/web-view', 'packages/app/src/renderer/kept-web-views', 'packages/app/src/main/web-views.ts', 'packages/app/src/main/pages.ts', 'packages/app/src/main/page-dialogs.ts', 'packages/app/src/preload/page.ts', 'packages/app/src/shared/page-dialog.ts', 'packages/app/src/main/driving-controls.ts', 'packages/app/src/preload/driving-controls.ts', 'packages/app/src/shared/driving-controls.ts'] },
  { name: 'permissions', phase: 'first', needs: ['threads'], paths: ['packages/app/src/renderer/site-permissions', 'packages/app/src/main/site-permissions.ts', 'packages/app/src/shared/site-permissions.ts', 'packages/app/src/main/outside-apps.ts'] },
  // The thread panes.mjs made (shared.paned).
  { name: 'session', phase: 'first', needs: ['threads', 'panes'], paths: ['packages/app/src/renderer/notifications', 'packages/app/src/renderer/local-state', 'packages/app/src/main/notify.ts', 'packages/app/src/main/windows.ts', 'packages/app/src/main/app-windows.ts'] },
  // The second machine is set up here (shared.second), for remote and outside.
  { name: 'settings', phase: 'first', needs: ['threads'], paths: ['packages/app/src/renderer/settings/', 'packages/app/src/renderer/fonts', 'packages/app/src/main/machines.ts', 'packages/app/src/main/menu-bar.ts', 'packages/app/src/main/tray-host.ts'] },
  // Over the web (where web-view frames its pages): the images' thread (images.mjs) and the thread panes.mjs made.
  { name: 'web', phase: 'first', needs: ['threads', 'images', 'panes'], paths: ['packages/app/src/renderer/web-view', 'packages/app/src/renderer/web-bridge', 'packages/app/src/renderer/web-access', 'packages/app/src/renderer/page-app', 'packages/app/src/renderer/pair-gate'] },
  { name: 'remote', phase: 'first', needs: ['threads', 'settings'], paths: ['packages/app/src/renderer/profile-ui', 'packages/app/src/renderer/machine-', 'packages/app/src/main/forwards.ts'] },
  { name: 'outside', phase: 'first', needs: ['threads', 'settings'], paths: ['packages/app/src/renderer/sidebar/'] },
  { name: 'project', phase: 'first', needs: ['threads'] },
  // Finds what the first phase left: its threads, the one window left open, the second machine’s project.
  { name: 'reopen', phase: 'reopen', needs: ['session', 'remote', 'restart'] },
  { name: 'restart', phase: 'reopen', needs: ['threads'], paths: ['packages/app/src/main/restart.ts', 'packages/app/src/main/lifecycle.ts', 'packages/app/src/main/command-line.ts'] },
  { name: 'generation', phase: 'generation', needs: ['threads'], paths: ['packages/app/src/main/service.ts'] },
  { name: 'owner', phase: 'owner', needs: ['threads'], paths: ['packages/app/src/main/owner.ts', 'packages/app/src/renderer/OwnerNotice.tsx'] },
  { name: 'author', phase: 'beside' },
  { name: 'oauth', phase: 'beside' },
]

/** The areas to run for those asked (all, for none), with what they need, in order; an unknown name throws. */
export function resolveAreas(asked) {
  const byName = new Map(AREAS.map((area) => [area.name, area]))
  for (const name of asked) if (!byName.has(name)) throw new Error(`no smoke area "${name}" (areas: ${AREAS.map((area) => area.name).join(', ')})`)
  if (!asked.length) return AREAS.map((area) => area.name)
  const wanted = new Set()
  const add = (name) => { if (!wanted.has(name)) { wanted.add(name); for (const need of byName.get(name).needs ?? []) add(need) } }
  for (const name of asked) add(name)
  return AREAS.map((area) => area.name).filter((name) => wanted.has(name))
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  try {
    console.log(resolveAreas(process.argv.slice(2)).join(' '))
  } catch (error) {
    console.error(`smoke: ${error.message}`)
    process.exit(2)
  }
}
