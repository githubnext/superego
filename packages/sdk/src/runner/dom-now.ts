// A DOM from now on, for the rest of the run: what this repository's own vitest run (vitest.config.ts) loads before a
// profile's 'superego/ui' and 'superego/testing', as `superego extension test` loads them (modules.ts). What decides as
// it loads whether there's a DOM (Base UI's layout effects, which its dialogs, menus and the lightbox need to open)
// decides as it does in the window, in a test that runs in Node.
import { useDom } from '../testing/dom.ts'

useDom()
