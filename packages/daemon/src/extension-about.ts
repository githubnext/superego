// What an extension says of itself (`ExtensionAbout`), as the daemon keeps it: a daemon half's, or a window's declaration.
import type { ExtensionAbout, ExtensionGroup } from '@superegotools/protocol'

/** The groups an extension can be listed under (`ExtensionAbout.group`). */
const GROUPS = new Set<string>(['beside', 'agent', 'thread', 'around'] satisfies ExtensionGroup[])

/** What an extension says of itself, and only that: the fields `ExtensionAbout` has, each of its type (a window's declaration is anyone's JSON). */
export function aboutOf(about: ExtensionAbout): ExtensionAbout {
  const { name, title, description, required, group, core, experimental, load, version, api, panes, secrets } = about
  const kinds = panes && typeof panes === 'object' && !Array.isArray(panes) ? Object.entries(panes).filter(([, about]) => typeof about === 'string' && about) : []
  const files = Array.isArray(secrets) ? secrets.filter((file) => typeof file === 'string' && file && !/[\\/]/.test(file)) : []
  return {
    name, ...(typeof title === 'string' && title ? { title } : {}), ...(typeof description === 'string' && description ? { description } : {}), ...(required === true ? { required } : {}),
    ...(typeof group === 'string' && GROUPS.has(group) ? { group } : {}), ...(core === true ? { core } : {}), ...(experimental === true || experimental === 'off' ? { experimental } : {}),
    ...(load === 'always' ? { load } : {}),
    ...(typeof version === 'string' ? { version } : {}), ...(typeof api === 'string' ? { api } : {}), ...(kinds.length ? { panes: Object.fromEntries(kinds) } : {}),
    ...(files.length ? { secrets: files } : {}),
  }
}
