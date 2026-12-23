// The machines this window asked to have put away (a thread archived with its machine, a kept one deleted), by the place
// their job is under (`placeKey`): what that job then asks over the window, it asks here alone. Any other window has it as
// a row, to be answered from too. This window's own for as long as it's open, a reload included (the browser's session:
// tabs share the rest of the storage).
import { createStore } from './local-state.ts'

const KEY = 'superego.askedHere'
const kept = (): readonly string[] => {
  try { return JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as string[] } catch (error) {
    console.warn('What this window asked to have put away didn’t read: its questions are rows', error)
    return []
  }
}
const store = createStore<readonly string[]>('askedHere', typeof sessionStorage === 'undefined' ? [] : kept())
function set(next: readonly string[]) {
  store.set(next)
  try { sessionStorage.setItem(KEY, JSON.stringify(next)) } catch (error) { console.warn('What this window asked to have put away won’t outlive a reload', error) }
}

export const noteAsked = (key: string) => { if (!store.get().includes(key)) set([...store.get(), key]) }
export const forgetAsked = (key: string) => { if (store.get().includes(key)) set(store.get().filter((k) => k !== key)) }
/** The places whose questions are asked over this window. */
export const useAskedHere = () => store.use()
/** A page of its own again (tests). */
export const resetAskedHere = () => set([])
