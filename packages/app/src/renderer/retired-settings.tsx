// The app's retired settings that couldn't be taken out as it started (registerAppSettings' migration): said in the
// window, as the app tells it in its settings (`RETIRED_SETTINGS`' data). Tried again as the app next starts.
import { useEffect } from 'react'
import { useSettings } from './client.ts'
import type { UiApi } from './extension-api.ts'
import { APP, RETIRED_SETTINGS } from '../shared/app-settings.ts'
import { useApp } from './registry.tsx'
import { sayFailure } from './sidebar/state.ts'

export function registerRetiredSettings(core: UiApi) {
  core.slot('overlay', RetiredSettings)
}

function RetiredSettings() {
  const app = useApp()
  const data = useSettings(APP, true)?.sections.find((section) => section.id === RETIRED_SETTINGS)?.data as { problem?: string } | undefined
  const problem = data?.problem
  useEffect(() => {
    if (problem) sayFailure('Settings', `Couldn’t clean up old settings (tried again as ${app.name} next starts)`, new Error(problem))
  }, [problem, app.name])
  return null
}
