// How many lines a change adds and removes, in their colours: in a thread's rows, a tab's note, a card. The diffs
// themselves are diffs/ (the kit's `Diff` and `DiffFilesView`).

/** How many lines were added and removed, +3 −1 in their colours; a side that's 0 left out. */
export const DiffStat = ({ added, removed }: { added: number; removed: number }) => (
  <>{added > 0 && <span className="stat--add">+{added}</span>}{added > 0 && removed > 0 && ' '}{removed > 0 && <span className="stat--del">−{removed}</span>}</>
)
