// Files dropped on the message box: attached, or with ⌥ held, their paths typed at the caret instead. A path is this
// computer's (the bridge's `pathForFile`): a file with none (one dragged from a web page, or any in a browser or on a
// phone, where there's no bridge to ask) is attached even then. The paths are absolute, so typed plainly rather than as
// `@` mentions (which name a file in the thread's folder).

/** What a drop does: the paths to type, and the files to attach. */
export function sortDrop(files: readonly File[], typePaths: boolean, pathOf: ((file: File) => string) | undefined): { paths: string[]; attach: File[] } {
  if (!typePaths || !pathOf) return { paths: [], attach: [...files] }
  const paths: string[] = []
  const attach: File[] = []
  for (const file of files) {
    const path = pathOf(file)
    if (path) paths.push(typedPath(path))
    else attach.push(file)
  }
  return { paths, attach }
}

/**
 * A path as it's typed: bare, or in double quotes when it has a space or a character that would end it, as `@` mentions
 * quote theirs (`mentionRef`); a quote in it escaped.
 */
export function typedPath(path: string): string {
  const quoted = /[\s"'`()[\]{}<>,;]/.test(path) || /[.:!?]$/.test(path)
  return quoted ? `"${path.replace(/["\\]/g, '\\$&')}"` : path
}

/** `text` with `words` put in place of what's selected (`start` to `end`), a space either side unless one's there; and the caret after them. */
export function insertWords(text: string, start: number, end: number, words: readonly string[]): { text: string; caret: number } {
  const before = text.slice(0, start)
  const after = text.slice(end)
  const insert = `${before && !/\s$/.test(before) ? ' ' : ''}${words.join(' ')}${/^\s/.test(after) ? '' : ' '}`
  return { text: before + insert + after, caret: start + insert.length }
}
