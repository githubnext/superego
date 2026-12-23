/**
 * 'superego/testing': test an extension as it runs, with `superego extension test`. A daemon half against a real daemon
 * with a scripted model (`testDaemon`, `say`, `silent`, `callTool`), and whether what it started still runs (`isRunning`). A UI
 * half in a real window over a fake bridge or a test daemon (`mountUi`, `fakeMachine`, `daemonMachine`, `testThread`), in
 * a DOM of its own. A pane kind against what it declares to the agent (`paneKindProblems`, `askPane`, `checkPaneKind`).
 */
export { testDaemon, type TestDaemon, type TestDaemonOptions, type Watched } from './testing/daemon.ts'
export { callTool, callTools, fail, say, silent, type Turn } from './testing/model.ts'
export { isRunning } from './testing/process.ts'
export { askPane, checkPaneKind, paneKindProblems, type PaneAsk, type PaneCheck } from './testing/panes.ts'
export {
  daemonMachine, fakeMachine, mountUi, testThread, type FakeMachineOptions, type MountOptions, type Rendered, type RenderWhat, type TestMachine, type TestWhere, type TestWindow,
} from './testing/window.tsx'
