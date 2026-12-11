// Settings as data: sections of typed settings that any part of Superego (core, bundled modules, extensions) registers, and a
// generic UI renders. Machine settings live in that machine's daemon; app settings in the app. Both speak the same
// `settings.*` methods.

/** A value as JSON has it: what live values, methods and actions carry. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export type SettingOption = { value: string; label: string; description?: string; group?: string }

export type SettingType =
  | { type: 'boolean' }
  /** Text, in the clear: a key or token is a `secret`. */
  | { type: 'string'; placeholder?: string }
  /**
   * A key or token, kept in the machine's secret store (the OS keychain, or an encrypted file in the data folder), not
   * with the settings: a snapshot's value for it is only whether it's set (`true` or `false`), never the secret. Only the
   * user sets it (`secrets.set`, a consent action): in Settings, or `superego secrets set <key>` in their own terminal.
   * Its extension reads it with `superego.secrets.get(key)`. A machine's setting only (needs the `secrets` feature).
   */
  | { type: 'secret'; placeholder?: string }
  | { type: 'number'; min?: number; max?: number; step?: number }
  /**
   * One of `options`; `null` is allowed when `nullable`, shown as `nullLabel`. `slider`: drawn as steps along a slider,
   * in the options' order (a scale, like sizes), rather than a menu. A few options (five at most, not `nullable`), any of
   * them with a `description`, show all at once, each with its description, rather than in a menu.
   */
  | { type: 'choice'; options: SettingOption[]; nullable?: boolean; nullLabel?: string; slider?: boolean }
  /** A font family installed where the client runs, or `null` for the default. The client lists the fonts. */
  | { type: 'font'; monospace?: boolean; nullLabel?: string }
  /** A CSS colour (`#2f5bd3`, `color(display-p3 …)`, `oklch(…)`): checked where it's shown, as the browser reads it. */
  | { type: 'color' }
  /** Shortcuts by action id, like `mod+shift+k`, or `null` for none: only what differs from the actions' own. */
  | { type: 'keymap' }
  /** Where the window's views go, by view id (see `app.layout`): only what differs from the views' own defaults. */
  | { type: 'layout' }
  /** Threads pinned to the top of the sidebar, in their order: each by its machine and id (`[{ machine, thread }]`). */
  | { type: 'pins' }
  /** Ids, in their order (`["site", "tuna"]`): the projects pinned, say. */
  | { type: 'ids' }
  /** Models, in their order, each as `provider/model` (`["anthropic/claude-opus-5-5"]`). */
  | { type: 'models' }
  /** The window's theme, by id (a family's, with its light and dark, or a single one's): the client lists those it has. */
  | { type: 'theme' }
  /**
   * (API ^5.45) A profile, by name, or `null` for none (shown as `nullLabel`, "None" unless said): one of the machine's
   * profiles (the user's, their sources', the app's). A machine's setting only: clients see it as a `choice` of them,
   * as they are now.
   */
  | { type: 'profile'; nullLabel?: string }

/** A setting as clients see it: its type, with options resolved for the current state (a `profile`'s as a `choice`). */
export type SettingInfo = Exclude<SettingType, { type: 'profile' }> & {
  key: string
  title: string
  description?: string
  default: Json
  /** Shown but not editable, with why. */
  disabled?: string
  hidden?: boolean
  /** It records the user's consent (lets devices or outside agents in): only the user changes it, never an agent. */
  consent?: true
  /** A word on it from the machine, shown under it: where a secret is kept. */
  note?: string
  /** What went wrong with it, shown under it as an error: a secret that couldn't be moved into the secret store. */
  problem?: string
}

/**
 * The pages of the app's own Settings an app section can show under: `appearance`, `workspace` (panes, wrapping, the
 * sidebar, what the window offers), `notifications` (and where the app sits: the menu bar), `hotkeys` (Shortcuts), or
 * `general` (App & CLI, where a section that names none goes). A machine's sections go without: the client puts them
 * on its machine pages by their ids. (`workspace` and `notifications`: API ^5.77; an older app shows them on General.)
 */
export type AppSettingsTab = 'general' | 'appearance' | 'workspace' | 'notifications' | 'hotkeys'

export type SectionInfo = {
  id: string
  title: string
  description?: string
  order: number
  /** An app section's tab (General when left out). */
  tab?: AppSettingsTab
  settings: SettingInfo[]
  /** A custom component the client draws below the settings, by id (e.g. "providers"). */
  ui?: string
  /** Read-only state for the custom component. */
  data?: Json
  /** The live value (`value.watch`) the custom component draws from instead, given to it as its `data`. */
  value?: string
}

export type SettingsSnapshot = { sections: SectionInfo[]; values: Record<string, Json> }

/** A section declared as plain data, as a client sends it: no computed types, no custom component data. */
export type DeclaredSection = {
  id: string
  title: string
  description?: string
  order?: number
  /** Its tab in the app's Settings (General when left out). */
  tab?: AppSettingsTab
  /** `hidden`: kept, and changed where its owner offers it (a view's menu, a shortcut), but not shown in Settings. */
  settings: (SettingType & { key: string; title: string; description?: string; default: Json; hidden?: boolean })[]
}

export type ProviderAuthInfo = {
  id: string
  name: string
  /** How the provider is authenticated now, if at all: `source` is e.g. an env var or "stored credential". */
  auth?: { type: 'api_key' | 'oauth'; source?: string }
  /** Whether Superego stores its credential, and so can sign out. */
  stored: boolean
  apiKey: boolean
  /** Signing in with an API key asks for more than the key (a region, an account, which credentials): a flow to run. */
  keyFlow?: true
  /** The environment variables it reads its credentials from, as the daemon runs. */
  env?: string[]
  /** The label of its OAuth sign-in, when it has one. */
  oauth?: string
  /** How many models it offers: with its sign-in, those that sign-in reaches. */
  models: number
  /** One the user added (an OpenAI-compatible endpoint, in models.json): its base URL and model ids. */
  custom?: { baseUrl: string; models: string[] }
  /** (5.75) An extension's provider (`DaemonExtension.providers`): no models, a key for that extension to use. */
  extension?: { name: string; title: string }
  /** (5.75) Where to get a key for it. */
  url?: string
  /** (5.75) The extensions that read its key, or want to (`providerKeys`), and whether they may. */
  readers?: KeyReader[]
}

/**
 * (5.75) An extension that reads a provider's key, or asks to: `granted` true, allowed; false, refused (or revoked);
 * unset, not answered yet (its first read asks). `always`: a bundled one, which reads keys without asking.
 */
export type KeyReader = { extension: string; title: string; granted?: boolean; always?: true }

/**
 * (5.75) What a machine asks the user now (its `KEY_ASKS` value): an extension that tried to read a provider's key it
 * declared it wants (`providerKeys`), not yet allowed or refused. Answered with `extensions.grantKey`.
 */
export type KeyAsk = { extension: string; title: string; provider: string; name: string; at: number }
export const KEY_ASKS = 'extensions.keyAsks'

/**
 * An OpenAI-compatible provider to add (`providers.save`), or one added before to change (`id`). `key`: its API key,
 * kept as other providers' are; left out, the one it has stays; `null` takes it away. `models`: their ids; left out
 * or empty, those its endpoint lists at `<baseUrl>/models`.
 */
export type CustomProviderInput = { id?: string; name: string; baseUrl: string; key?: string | null; models?: string[] }

/**
 * A provider that rejected this machine's credentials (an invalid or expired key, a sign-in that couldn't be renewed),
 * as the machine's `auth.rejected` value lists them. Until its credentials change or someone retries, new turns for it
 * wait without asking it, and the threads it failed wait for sign-in; they go on by themselves once it's signed in.
 */
export type ProviderRejection = {
  provider: string
  /** The provider's name, as Settings → Models & Providers shows it. */
  name: string
  /** What happened, in a few words: "Anthropic rejected the API key". */
  summary: string
  /** The provider's own error, as the first run it failed got it. */
  detail: string
  /** When it first rejected them, ms since the epoch. */
  since: number
  /** The threads waiting for sign-in. */
  threads: string[]
  /** Set while the waiting threads are being retried. */
  retrying?: boolean
}

/** The value naming the providers that rejected a machine's credentials: `ProviderRejection[]`, empty when none. */
export const AUTH_REJECTED = 'auth.rejected'

/**
 * The machine setting that says its first-run setup (a model to think with) is done: false on a fresh data folder until
 * setup is finished or skipped, or a model is found working; a folder that already has threads counts as done. Hidden
 * from Settings.
 */
export const ONBOARDED = 'onboarding.seen'

/** What a sign-in flow asks the user, mirroring pi-ai's AuthPrompt. */
export type AuthPrompt =
  | { type: 'text' | 'secret' | 'manual_code'; message: string; placeholder?: string }
  | { type: 'select'; message: string; options: { id: string; label: string; description?: string }[] }

/** What a sign-in flow tells the user, mirroring pi-ai's AuthEvent. */
export type AuthEvent =
  | { type: 'info'; message: string; links?: { url: string; label?: string }[] }
  /**
   * A page to open in the browser. `callback`: the loopback address (`http://127.0.0.1:<port>/<path>`) the flow's
   * machine listens on for the page's redirect. A desktop app whose machine is another computer may listen at the same
   * address on its own while the flow is open, and answer the flow's `manual_code` prompt with the whole URL it was
   * sent to, as a user pasting it would.
   */
  | { type: 'auth_url'; url: string; instructions?: string; callback?: string }
  | { type: 'device_code'; userCode: string; verificationUri: string }
  | { type: 'progress'; message: string }
  | { type: 'prompt'; id: string; prompt: AuthPrompt }
  /** A prompt no longer needs an answer: answered (by anyone), or the browser callback arrived before a pasted code. */
  | { type: 'prompt_closed'; id: string }
  | { type: 'done' }
  | { type: 'failed'; message: string }
