// Provider key grants, pending window asks, and per-extension key/sign-in access for the extension host.
import { bool, KEY_ASKS, obj, RpcError, str, type Json, type KeyAsk, type KeyReader } from '@superegotools/protocol'
import { defineAction, type ProviderSignIn } from './extension.ts'
import type { Host } from './host.ts'
import { ProviderGrants } from './provider-grants.ts'
import { SIGN_IN_ROUTES } from './providers.ts'

export type ProviderKeyRecord = {
  name: string
  title?: string
  bundled: boolean
  keys?: string[]
}

export type ProviderKeyCaller = {
  name: string
  title?: string
  bundled: boolean
  profile: boolean
  keys: string[]
  signal: AbortSignal
}

/** How long a first read waits for the user's answer before it fails (the ask stays until it's answered). */
const KEY_ASK_WAIT = 5 * 60_000

/**
 * Who may read another provider's key (`providerKey`, a provider in `providerKeys`): the user's say, kept, and what
 * the window asks them now (KEY_ASKS), each a first read of an extension waiting for the answer.
 */
export function createExtensionProviderKeys(
  host: Pick<Host, 'options' | 'settings' | 'router' | 'values' | 'agent'>,
  registry: { records(): Iterable<ProviderKeyRecord>; record(name: string): ProviderKeyRecord | undefined; titleOf(name: string): string | undefined },
) {
  const { options, settings, router, values } = host
  const grants = new ProviderGrants(options.dataDir)
  const setKeyAsks = values.core(KEY_ASKS, [])
  /** The asks waiting, by extension and provider: what the window shows, and each read waiting on it. */
  const keyAsks = new Map<string, { ask: KeyAsk; waiting: Set<(granted: boolean | undefined) => void> }>()
  const publishKeyAsks = () => setKeyAsks([...keyAsks.values()].map((a): KeyAsk => a.ask) as Json)

  /**
   * Ask the user whether `ask.extension` may read `ask.provider`'s key, once however many reads wait on it: their answer
   * (true, allowed), or false once refused, or undefined when it's waited `KEY_ASK_WAIT` or the extension is torn down.
   */
  function askForKey(ask: Omit<KeyAsk, 'at'>, signal: AbortSignal): Promise<boolean | undefined> {
    const id = `${ask.extension}\0${ask.provider}`
    let entry = keyAsks.get(id)
    if (!entry) {
      keyAsks.set(id, entry = { ask: { ...ask, at: Date.now() }, waiting: new Set() })
      publishKeyAsks()
    }
    const waiting = entry.waiting
    return new Promise((resolve) => {
      const done = (granted: boolean | undefined) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', gone)
        waiting.delete(done)
        resolve(granted)
      }
      const timer = setTimeout(() => done(undefined), KEY_ASK_WAIT)
      timer.unref?.()
      // Torn down: its asks go with it.
      const gone = () => {
        done(undefined)
        if (keyAsks.get(id)?.waiting === waiting) { keyAsks.delete(id); publishKeyAsks() }
      }
      if (signal.aborted) return gone()
      signal.addEventListener('abort', gone, { once: true })
      waiting.add(done)
    })
  }

  /** The user's answer for an extension and a provider: kept, and told to the reads waiting on it. */
  async function grantKey(extension: string, provider: string, granted: boolean) {
    await grants.set(extension, provider, granted)
    const id = `${extension}\0${provider}`
    const entry = keyAsks.get(id)
    if (entry) {
      keyAsks.delete(id)
      publishKeyAsks()
      for (const done of [...entry.waiting]) done(granted)
    }
    settings.invalidate()
  }

  router.register(defineAction({
    id: 'extensions.grantKey', title: "Let an extension read a provider's key", expose: ['ui', 'cli'], consent: true,
    description: "Allow (`granted: true`) or refuse and revoke (`false`) an extension reading a provider's API key it declared in its providerKeys.",
    params: obj({ extension: str(), provider: str(), granted: bool() }),
    async run({ extension, provider, granted }) { await grantKey(extension, provider, granted); return null },
  }))

  /**
   * Who reads a provider's key, or asks to: the bundled extensions that declare it (they read without asking), and
   * every other that declares it now or was answered before, with the answer.
   */
  function readersOf(provider: string): KeyReader[] {
    const readers = new Map<string, KeyReader>()
    for (const record of registry.records()) {
      if (!record.keys?.includes(provider)) continue
      const granted = grants.get(record.name, provider)
      readers.set(record.name, {
        extension: record.name, title: record.title ?? record.name,
        ...(record.bundled ? { always: true as const } : granted !== undefined ? { granted } : {}),
      })
    }
    for (const [extension, given] of Object.entries(grants.all())) {
      if (readers.has(extension) || given[provider] === undefined) continue
      readers.set(extension, { extension, title: registry.titleOf(extension) ?? extension, granted: given[provider] })
    }
    return [...readers.values()].sort((a, b) => a.title.localeCompare(b.title))
  }
  host.agent.useReaders(readersOf)

  /** The keys an extension listed in Settings → Extensions & MCP reads, each with its provider's name and the user's say. */
  const keysOf = (name: string) => {
    const record = registry.record(name)
    if (!record?.keys?.length) return []
    return record.keys.map((provider) => {
      const granted = grants.get(name, provider)
      return {
        provider, name: host.agent.providerName(provider) ?? provider,
        ...(record.bundled ? { always: true } : granted !== undefined ? { granted } : {}),
      }
    })
  }

  /** `providerKey` and `providerSignIn` bound to one extension's setup context. */
  function apiFor(caller: ProviderKeyCaller) {
    return {
      async providerKey(provider: string, { ask = true } = {}): Promise<string | undefined> {
        // A provider's key is the user's money: code that ships with the app reads any, an extension its own providers',
        // and another's only once the user says so.
        if (caller.bundled || host.agent.ownerOf(provider) === caller.name) return host.agent.providerKey(provider)
        const title = caller.title ?? caller.name
        const name = host.agent.providerName(provider) ?? provider
        if (!caller.keys.includes(provider)) throw new RpcError('not_allowed', `Extension ${caller.name} reads only the keys it declares: add '${provider}' to its providerKeys`)
        const where = caller.profile ? `Settings → Models & Providers, on ${name}'s row` : `Settings → Extensions & MCP, on ${title}'s row`
        const granted = grants.get(caller.name, provider)
        if (granted === true) return host.agent.providerKey(provider)
        if (granted === false) throw new RpcError('not_allowed', `${title} isn't allowed your ${name} API key: allow it in ${where}`)
        if (!ask) throw new RpcError('not_allowed', `${title} isn't allowed your ${name} API key yet: allow it in ${where}`)
        if (await askForKey({ extension: caller.name, title, provider, name }, caller.signal)) return host.agent.providerKey(provider)
        throw new RpcError('not_allowed', `${title} isn't allowed your ${name} API key: allow it in ${where}`)
      },
      async providerSignIn(provider: string): Promise<ProviderSignIn | undefined> {
        // The token is the user's account, not a key they gave: only code that ships with the app has requests made
        // with it, and only to the API it's for.
        if (!caller.bundled) throw new RpcError('not_allowed', `Extension ${caller.name}: only a bundled extension makes requests with a sign-in, not ${caller.profile ? "a profile's" : 'an installed one'}`)
        if (!SIGN_IN_ROUTES[provider]) throw new RpcError('unsupported', `No requests are made with ${provider}'s sign-in`)
        if (!await host.agent.signedIn(provider)) return undefined
        return {
          async fetch(path, init) {
            const response = await host.agent.signInFetch(provider, path, init)
            if (!response) throw new RpcError('not_signed_in', `Signed out of ${host.agent.providerName(provider) ?? provider}: sign in again in Settings → Models & Providers`)
            return response
          },
        }
      },
    }
  }

  return { keysOf, apiFor }
}
