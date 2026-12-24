// The models a machine will have, worked out before there is one from the names of its environment's variables
// (`OPENROUTER_API_KEY`), never their values: every model of each provider that would be signed in by them, as a fresh
// Superego there would list them, and the one it would start on. Each provider says itself which variables sign it in,
// as it's asked there, so nothing here lists them.
import type { Api, Model } from '@earendil-works/pi-ai'
import { createModels, getSupportedThinkingLevels, type Provider } from '@earendil-works/pi-ai/models'
import type { ModelCatalog } from '@superegotools/protocol'
import { withoutSubscriptionAuth, withoutSubscriptionEnv } from './claude-subscription.ts'
import { builtins } from './providers.ts'
import { FIRST, RECOMMENDED, recommendedOf } from './recommended.ts'

/** The thinking a machine starts with, until its Thinking is set. */
export const DEFAULT_THINKING = 'medium'

/** A provider's models as a catalogue lists them. */
export function listed(provider: Pick<Provider, 'id' | 'name'>, offered: readonly Model<Api>[]): ModelCatalog['models'] {
  const best = new Set(recommendedOf(provider.id, offered).map((m) => m.id))
  return offered.map((model) => ({
    value: `${provider.id}/${model.id}`, label: model.name, group: provider.name, thinking: model.reasoning ? getSupportedThinkingLevels(model) : [],
    ...(best.has(model.id) ? { recommended: true } : {}),
  }))
}

/** The providers in the order a default is picked from: the preferred ones first, then the rest by name. */
export function inOrder<P extends Pick<Provider, 'id' | 'name'>>(providers: readonly P[]): P[] {
  const rank = (id: string) => { const at = FIRST.indexOf(id); return at < 0 ? Infinity : at }
  return [...providers].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name))
}

/** The models there with variables by these names; undefined when they sign in to no provider. */
export async function modelsWith(names: readonly string[]): Promise<ModelCatalog | undefined> {
  const has = new Set(names)
  const models = createModels({
    // A value for each, as a provider asks only whether it's there.
    authContext: withoutSubscriptionEnv({ env: async (name) => has.has(name) ? 'set' : undefined, fileExists: async () => false }),
  })
  for (const provider of builtins()) models.setProvider(provider.id === 'anthropic' ? withoutSubscriptionAuth(provider) : provider)
  const offered = new Map<string, readonly Model<Api>[]>()
  await Promise.all(models.getProviders().map(async (provider) => {
    if (await models.checkAuth(provider.id).catch(() => undefined)) offered.set(provider.id, await models.getAvailable(provider.id))
  }))
  const signedIn = models.getProviders().filter((provider) => offered.get(provider.id)?.length)
  if (!signedIn.length) return undefined
  const list = [...signedIn].sort((a, b) => a.name.localeCompare(b.name)).flatMap((provider) => listed(provider, offered.get(provider.id)!))
  const preferred = inOrder(signedIn).flatMap((provider) => recommendedOf(provider.id, offered.get(provider.id)!).slice(0, 1).map((m) => ({ provider: provider.id, value: `${provider.id}/${m.id}`, label: m.name, group: provider.name })))
  const [first] = preferred
  return {
    models: list,
    favourites: preferred.filter((m) => m === first || RECOMMENDED[m.provider]).map(({ provider: _, ...favourite }) => favourite),
    default: { ...(first ? { model: first.value } : {}), thinking: DEFAULT_THINKING },
  }
}
