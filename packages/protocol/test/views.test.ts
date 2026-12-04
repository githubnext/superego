// A data view's declaration, checked: a window's fits beside the thread; a thread's, beside it and a pane. The sidebar
// is the core's: no view goes there.
import { expect, it } from 'vitest'
import { dataViewProblem, type DataView } from '../src/views.ts'

const view = (context: DataView['context'], fits: DataView['fits']): DataView => ({ title: 'V', context, fits, value: 'x.v' })

it("takes a window's view beside, a thread's beside or in a pane, and refuses the rest", () => {
  expect(dataViewProblem(view('window', ['beside']))).toBeUndefined()
  expect(dataViewProblem(view('thread', ['beside', 'pane']))).toBeUndefined()
  expect(dataViewProblem(view('window', ['pane']))).toBe("can't be drawn in pane (a window view fits beside)")
  expect(dataViewProblem(view('window', ['sidebar' as never, 'beside']))).toBe("can't be drawn in sidebar (a window view fits beside)")
  expect(dataViewProblem(view('thread', ['sidebar' as never, 'beside']))).toBe("can't be drawn in sidebar (a thread view fits beside and pane)")
})
