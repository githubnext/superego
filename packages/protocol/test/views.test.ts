// A data view's declaration, checked: a window's fits beside the thread; a thread's, beside it and a pane. The sidebar
// is the core's: no view goes there, and one put there too is taken in the rest of its places.
import { expect, it } from 'vitest'
import { dataViewProblem, withoutGonePlaces, type DataView } from '../src/views.ts'

const view = (context: DataView['context'], fits: DataView['fits']): DataView => ({ title: 'V', context, fits, value: 'x.v' })

it("takes a window's view beside, a thread's beside or in a pane, and refuses the rest", () => {
  expect(dataViewProblem(view('window', ['beside']))).toBeUndefined()
  expect(dataViewProblem(view('thread', ['beside', 'pane']))).toBeUndefined()
  expect(dataViewProblem(view('window', ['pane']))).toBe("can't be drawn in pane (a window view fits beside)")
  expect(dataViewProblem(view('window', ['header' as never, 'beside']))).toBe("can't be drawn in header (a window view fits beside)")
})

it('drops the places gone with the rail, refusing a view only when they were all it fit', () => {
  expect(dataViewProblem(view('window', ['sidebar' as never, 'beside']))).toBeUndefined()
  expect(dataViewProblem(view('thread', ['rail', 'drawer'] as never))).toBe('fits only rail, drawer, gone in 5.73: make it a pane')
  expect(withoutGonePlaces({ ...view('thread', ['sidebar', 'beside', 'pane'] as never), default: ['sidebar', 'beside'] as never, narrow: 'drawer' as never }))
    .toEqual({ ...view('thread', ['beside', 'pane']), default: ['beside'] })
  expect(withoutGonePlaces({ ...view('thread', ['sidebar', 'pane'] as never), default: 'sidebar' as never })).toEqual(view('thread', ['pane']))
})
