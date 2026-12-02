// Files dropped on the message box: attached, or with ⌥ held, their paths typed at the caret.
import { describe, expect, it } from 'vitest'
import { insertWords, sortDrop, typedPath } from '../src/renderer/dropped-paths.ts'

const file = (name: string) => new File(['x'], name)
const paths: Record<string, string> = { 'a.ts': '/Users/me/dev/x/a.ts', 'my notes': '/Users/me/my notes', 'page.png': '' }
const pathOf = (f: File) => paths[f.name] ?? ''

describe('dropping files on the message box', () => {
  it('attaches them without ⌥', () => {
    const files = [file('a.ts'), file('my notes')]
    expect(sortDrop(files, false, pathOf)).toEqual({ paths: [], attach: files })
  })

  it('types their paths with ⌥, a folder as a file, and attaches one that has no path', () => {
    const [a, folder, page] = [file('a.ts'), file('my notes'), file('page.png')]
    expect(sortDrop([a, folder, page], true, pathOf)).toEqual({ paths: ['/Users/me/dev/x/a.ts', '"/Users/me/my notes"'], attach: [page] })
  })

  it('attaches them with ⌥ where there are no paths (a browser, a phone)', () => {
    const files = [file('a.ts')]
    expect(sortDrop(files, true, undefined)).toEqual({ paths: [], attach: files })
  })

  it('quotes a path as @ mentions quote theirs', () => {
    expect(typedPath('/tmp/a.ts')).toBe('/tmp/a.ts')
    expect(typedPath('/tmp/my file.ts')).toBe('"/tmp/my file.ts"')
    expect(typedPath('/tmp/(draft)')).toBe('"/tmp/(draft)"')
    expect(typedPath('/tmp/odd"name')).toBe('"/tmp/odd\\"name"')
  })

  it('puts them in place of the selection, spaced from what is around them, the caret after', () => {
    expect(insertWords('', 0, 0, ['/a', '"/b c"'])).toEqual({ text: '/a "/b c" ', caret: 10 })
    expect(insertWords('look at', 7, 7, ['/a'])).toEqual({ text: 'look at /a ', caret: 11 })
    expect(insertWords('look at  now', 8, 8, ['/a'])).toEqual({ text: 'look at /a now', caret: 10 })
    expect(insertWords('see THIS please', 4, 8, ['/a'])).toEqual({ text: 'see /a please', caret: 6 })
  })
})
