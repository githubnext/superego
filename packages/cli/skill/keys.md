# Provider keys

(API ^5.75) An extension that calls a provider's API itself (Replicate for images, OpenRouter for a model the agent
doesn't run on) reads the user's API key for it with `superego.providerKey(provider)`, in its daemon half. Never ask
for a key in a setting of your own when the provider is one of these: the user keeps each key once, in
Settings → Models & Providers.

| Whose provider | Declare it | Reading its key |
|---|---|---|
| Your own (Replicate) | `providers: [{ id, name, url?, env? }]` | free. Settings → Models & Providers lists it beside the model providers, with a key field and `url` as Get a key |
| Another's (`openai`, `anthropic`, `openrouter`, another extension's) | `providerKeys: ['openai']` | the user's say, once per extension and provider |
| Any, from a bundled extension | `providerKeys`, to say so | free |

- **Your own provider's id** is your extension's name, or `<name>.<what>` for a second one, and no model provider's:
  anything else refuses your extension as it's set up. Its key is kept where the providers' are (`auth.json`).
- **What's found**: the key stored in Settings → Models & Providers, else the provider's variable in the user's login
  shell's environment, then the daemon's: a model provider's `*_API_KEY` (`OPENAI_API_KEY`), yours its `env`
  (`REPLICATE_API_TOKEN`). Undefined when there's none: say where to add one.
- **An API key only**: never an OAuth sign-in's token (a ChatGPT or Claude subscription, Copilot's), but for a sign-in
  that mints a key for exactly this (OpenRouter's). A bundled extension can have the daemon make requests with a
  sign-in instead (`superego.providerSignIn('openai-codex')`, Canvas's images on a ChatGPT plan): the token stays there.
- **Another's key**: the first call asks in the window (at the sidebar's foot) and waits for the answer, up to five
  minutes; the user can also allow it ahead on your row in Settings → Extensions & MCP, or on the provider's row in
  Settings → Models & Providers, and revoke it there. Refused, revoked, unanswered or not in `providerKeys`, the call
  throws an `RpcError` (`not_allowed`) that says where to allow it: show it to the user as it is. `{ ask: false }`
  fails at once instead, for a check that mustn't wait (whether a pane's button can work).
- The answer is the user's: `extensions.grantKey` records their consent, refused to your `dispatch` as to an agent.

```ts
import { defineAction, defineDaemonExtension, obj, RpcError, str } from 'superego'

export default defineDaemonExtension({
  name: 'replicate', title: 'Replicate images', api: '^5.75',
  providers: [{ id: 'replicate', name: 'Replicate', url: 'https://replicate.com/account/api-tokens', env: 'REPLICATE_API_TOKEN' }],
  // To write the prompt with GPT first: the user's OpenAI key, once they allow it.
  providerKeys: ['openai'],
  setup(superego) {
    superego.method('replicate.ready', async () => ({ ready: Boolean(await superego.providerKey('replicate')) }))
    superego.action(defineAction({
      id: 'replicate.image', title: 'Make an image on Replicate', expose: ['ui', 'cli'],
      params: obj({ prompt: str() }),
      async run({ prompt }) {
        const token = await superego.providerKey('replicate')
        if (!token) throw new RpcError('no_key', 'Add a Replicate API token in Settings → Models & Providers, or set REPLICATE_API_TOKEN in your shell')
        const response = await fetch('https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'wait' },
          body: JSON.stringify({ input: { prompt } }),
        })
        if (!response.ok) throw new RpcError('failed', `Replicate: ${response.status} ${await response.text()}`)
        return (await response.json()) as { output: string[] }
      },
    }))
  },
})
```

Test it with `superego/testing`'s `testDaemon`: write the key to `auth.json` in its `dataDir`
(`{ "replicate": { "type": "api_key", "key": "r8-test" } }`), or give `loginEnv: async () => ({ env: { REPLICATE_API_TOKEN: 'r8-test' } })`.
Its extensions are set up as bundled ones are, so another provider's key reads there without asking.
