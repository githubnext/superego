// Under WSLg (the Linux app on a Windows desktop): what failed of fitting the app to Windows (its fonts, its
// notifications), as the app tells it in its settings (`WSLG`'s data), said in the window; and whether the app runs
// there at all, for what only matters there (a project folder on a Windows drive, NewProject.tsx).
import { useEffect } from 'react'
import { APP } from '../shared/app-settings.ts'
import { WSLG, type WslgInfo } from '../shared/wslg.ts'
import { useSettings } from './client.ts'
import type { UiApi } from './extension-api.ts'
import { sayFailure } from './sidebar/state.ts'

export function registerWslg(core: UiApi) {
  core.slot('overlay', WslgProblems)
}

/** What the app says under WSLg; undefined elsewhere (or in a browser, whose app has no such section). */
export function useWslg(): WslgInfo | undefined {
  return useSettings(APP, true)?.sections.find((section) => section.id === WSLG)?.data as WslgInfo | undefined
}

function WslgProblems() {
  const problems = useWslg()?.problems ?? []
  const said = problems.join(' ')
  useEffect(() => {
    if (said) sayFailure('Windows', 'Under WSLg', new Error(said))
  }, [said])
  return null
}
