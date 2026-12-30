# Provider keys and secrets

A provider's API key is the user's, kept once for every extension. A key or token of your extension's own is a
[secret](#secrets).

## Provider keys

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

## Secrets

A key or token is a setting of type `secret` in the extension's section. Its value lives in the machine's secret store;
every client (the window, `superego settings`, the Superego agent, `settings.get` over RPC, snapshots) sees only `true` or `false`.

- The user sets it in Settings (Save, Replace, Clear) or with `superego secrets set <key>` in their own terminal. That's
  a consent action (`secrets.set`), refused to a thread's shell and to every extension (`dispatch`, `machines.call`),
  here or on another machine. The action log shows `•••`, and a `validate` message never contains it.
- Secrets, like `dir`, belong to the name: two profiles' extensions of one name share them.
- A secret's key is the extension's name, a dot, then lowercase letters, digits, `.`, `_` or `-` (`mail.api-token`);
  others are refused at registration.

<!-- check: daemon; declare function connect(token: string): void -->
```ts
superego.settings.register({ id: 'mail', title: 'Mail', settings: [
  { key: 'mail.token', title: 'API token', description: 'From your mail provider’s settings.', type: { type: 'secret', placeholder: 'fmu1-…' } },
] })
const reconnect = async () => { const token = await superego.secrets.get('mail.token'); if (token) connect(token) }
superego.secrets.onChange('mail.token', () => void reconnect())
void reconnect()
```

| Where | Store |
|---|---|
| macOS | the login keychain (`security`): a generic password, service `superego-secrets-<hash of the data folder>`, account the key |
| Linux with a Secret Service | `secret-tool` (GNOME Keyring, KWallet) |
| neither, or `SUPEREGO_SECRETS=file` | AES-256-GCM, each value bound to its key, in `~/.superego/secrets.json`, key in `~/.superego/secrets.key`, both 0600 |

`secrets.json` also records which keys are set and where, so a snapshot never asks the keychain. Settings shows where
each is kept.

It keeps tokens out of settings, snapshots, `superego settings`, the data folder as the Superego agent reads it, transcripts and logs.
It isn't a vault: code running as the user can read the keychain (`security find-generic-password`) or the key file,
and an allowed project profile has that reach.

A key in a `string` setting is plain text everywhere (a string's `secret: true` is gone; such a setting is refused).
Change its type to `secret` under the same key: the value moves into the store at the next setup.
