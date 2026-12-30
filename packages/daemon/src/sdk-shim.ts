// What `import … from 'superego'` resolves to where Node's loader hook can't reach (vitest): the same SDK object the daemon
// provides (profiles.ts). Keep the names in step with SDK_EXPORTS; a test checks.
/* eslint-disable */
const sdk = (globalThis as { __superegoSdk?: Record<string, never> }).__superegoSdk ?? {}
const get = (key: string) => (...args: unknown[]) => (sdk[key] as unknown as (...a: unknown[]) => unknown)(...args)
export const defineProfile = get('defineProfile'), defineExtension = get('defineExtension'), defineSignal = get('defineSignal'), canPark = get('canPark'), defineTool = get('defineTool')
export const section = get('section'), hook = get('hook'), wrapTool = get('wrapTool'), wrapSection = get('wrapSection')
export const defineDaemonExtension = get('defineDaemonExtension'), defineAction = get('defineAction'), spawnGroup = get('spawnGroup'), adoptGroup = get('adoptGroup'), loginShell = get('loginShell')
export const processTable = (sdk as Record<string, unknown>).processTable
export const RpcError = (sdk as Record<string, unknown>).RpcError, GenerationTask = (sdk as Record<string, unknown>).GenerationTask
export const arr = get('arr'), blockErrors = get('blockErrors'), bool = get('bool'), int = get('int'), lit = get('lit'), nullable = get('nullable'), num = get('num')
export const obj = get('obj'), opt = get('opt'), str = get('str'), union = get('union'), unknown = get('unknown')
export const mentionHref = get('mentionHref'), mentionRef = get('mentionRef')
export const describeReport = get('describeReport'), reportExcerpt = get('reportExcerpt')
export const WAKES_PER_HOUR = (sdk as Record<string, unknown>).WAKES_PER_HOUR
export const decisionName = get('decisionName'), questionLine = get('questionLine'), currentDecision = get('currentDecision')
export const decisionWords = get('decisionWords'), standingFor = get('standingFor')
export default sdk
