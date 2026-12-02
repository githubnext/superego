// What an author's files import by name, as `superego extension test` gives them: this Superego's own modules, each
// loaded once a test file imports it (hooks.ts, `ready`).
import { useDom } from '../testing/dom.ts'

/**
 * The window's modules load with a DOM there, as they do in the window, and it stays for the run (the one `mountUi`
 * uses): what decides as it loads whether there is one (Base UI's layout effects, which its dialogs and menus need to
 * open) decides as it does there, whichever file loads them first.
 */
let dom = false
const withDom = (load: () => Promise<Record<string, unknown>>) => () => {
  if (!dom) { useDom(); dom = true }
  return load()
}

export const modules: Record<string, () => Promise<Record<string, unknown>>> = {
  superego: () => import('../index.ts'),
  'superego/ui': withDom(() => import('../ui.ts')),
  'superego/testing': withDom(() => import('../testing.ts')),
  'superego/unstable': withDom(() => import('../unstable.ts')),
  // 'vitest' without what only the runner uses.
  vitest: async () => {
    const { collect: _collect, setFile: _setFile, setRunning: _setRunning, ...vitest } = await import('./vitest.ts')
    return vitest
  },
  react: () => import('react'),
  'react/jsx-runtime': () => import('react/jsx-runtime'),
  'react/jsx-dev-runtime': () => import('react/jsx-dev-runtime'),
  'react-dom': withDom(() => import('react-dom')),
  'react-dom/client': withDom(() => import('react-dom/client')),
}
