// How many lines a change adds and removes, in their colours: in a thread's rows, a tab's note, a card. The diffs
// themselves are diffs/ (the kit's `Diff` and `DiffFilesView`). `DiffSizeStat` says a change's size by its core files,
// its tests, lockfiles and generated files counted apart (diffs/files.ts's `diffSize`) and said in its tooltip.
import { Tooltip } from '@superegotools/ui'
import { describeSize, secondary, type DiffSize } from './diffs/files.ts'

/** How many lines were added and removed, +3 −1 in their colours; a side that's 0 left out. */
export const DiffStat = ({ added, removed }: { added: number; removed: number }) => (
  <>{added > 0 && <span className="stat--add">+{added}</span>}{added > 0 && removed > 0 && ' '}{removed > 0 && <span className="stat--del">−{removed}</span>}</>
)

/**
 * A change's headline +N −N: its core files', marked as such (underlined, its breakdown in a tooltip) when there are
 * tests, lockfiles or generated files counted apart; when there's nothing else, theirs, marked as only that. None for
 * no change at all. `note`: what's to know of the breakdown besides (that it's of some of the files only, say).
 */
export function DiffSizeStat({ size, note }: { size: DiffSize; note?: string }) {
  const breakdown = describeSize(size)
  const said = breakdown && note ? `${breakdown} (${note})` : breakdown
  const core = size.core.additions > 0 || size.core.deletions > 0
  const shown = said && !core ? secondary(size) : size.core
  if (!shown.additions && !shown.deletions) return null
  const stat = <><span className="stat--add">+{shown.additions.toLocaleString('en-US')}</span> <span className="stat--del">−{shown.deletions.toLocaleString('en-US')}</span></>
  if (!said) return <span className="diff-size">{stat}</span>
  return (
    <Tooltip content={said} side="bottom">
      <span className={`diff-size diff-size--core${core ? '' : ' diff-size--secondary'}`} role="img" aria-label={said}>{stat}</span>
    </Tooltip>
  )
}
