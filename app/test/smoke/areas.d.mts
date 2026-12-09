// The types of areas.mjs, for scripts/check-diff.ts.
export type Area = { name: string; phase: 'first' | 'reopen' | 'generation' | 'beside'; needs?: string[]; paths?: string[] }
export const AREAS: Area[]
export function resolveAreas(asked: string[]): string[]
