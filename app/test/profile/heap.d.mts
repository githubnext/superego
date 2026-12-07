export type HeapKindStats = { count: number; size: number }
export type HeapSummary = {
  totalMB: number
  nodes: number
  detached: { count: number; sizeMB: number; kinds: [string, number][] }
  kinds: Record<string, HeapKindStats>
}
export type HeapBrief = {
  totalMB: number
  nodes: number
  detached: { count: number; sizeMB: number; kinds: [string, number][] }
  kinds: Record<string, { count: number; sizeKB: number }>
}
export type HeapGrowthRow = { kind: string; count: number; sizeKB: number; countNow: number }

export function summarize(snapshot: unknown): HeapSummary
export function growth(a: HeapSummary, b: HeapSummary, n?: number): { byCount: HeapGrowthRow[]; bySize: HeapGrowthRow[] }
export function brief(summary: HeapSummary, n?: number): HeapBrief
