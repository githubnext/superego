/// <reference types="vite/client" />
// Any of Phosphor's icons by its name (kebab-case, as phosphoricons.com has it: `rocket-launch`), for what the user
// names rather than the app (a project's icon). Each is a module of its own, loaded the first time one is drawn: the
// whole set is never in the window's bundle. icons.tsx is for the ones the app itself uses.
import { useEffect, useState, type ReactNode } from 'react'
import type { Icon as PhosphorIcon, IconProps } from '@phosphor-icons/react'

type Loader = () => Promise<Record<string, unknown>>

/** `RocketLaunch` as Phosphor names it on the web: `rocket-launch`. */
export const kebabName = (pascal: string) => pascal.replace(/(?<!^)([A-Z])/g, '-$1').toLowerCase()

/** Every icon's loader, by its name. */
const loaders = new Map<string, Loader>()
try {
  // Vite turns this into a loader per file. Where nothing does (the SDK's test runner, in plain Node), it throws, and
  // there are no named icons: what draws one draws its fallback.
  const modules = import.meta.glob<Record<string, unknown>>('../node_modules/@phosphor-icons/react/dist/csr/*.es.js')
  for (const [path, load] of Object.entries(modules)) {
    const file = /([A-Za-z0-9]+)\.es\.js$/.exec(path)?.[1]
    if (file) loaders.set(kebabName(file), load)
  }
} catch { /* no Vite: no named icons (see above) */ }

/** Whether Phosphor has an icon of this name. */
export const hasIconNamed = (name: string) => loaders.has(name)

/** Every name an icon has, in Phosphor's order (alphabetical). */
export const iconNames = () => [...loaders.keys()]

const loaded = new Map<string, PhosphorIcon>()
const loading = new Map<string, Promise<PhosphorIcon | undefined>>()

/** The icon named `name`, loaded; undefined when Phosphor has none of that name (or it can't be loaded, said on the console). */
export function loadIcon(name: string): Promise<PhosphorIcon | undefined> {
  const have = loaded.get(name)
  if (have) return Promise.resolve(have)
  const load = loaders.get(name)
  if (!load) return Promise.resolve(undefined)
  let pending = loading.get(name)
  if (!pending) {
    pending = load().then((module) => {
      const icon = Object.entries(module).find(([key]) => key.endsWith('Icon'))?.[1] as PhosphorIcon | undefined
      if (icon) loaded.set(name, icon)
      return icon
    }, (error: Error) => {
      console.error(`Loading the icon ${name} failed`, error)
      loading.delete(name)
      return undefined
    })
    loading.set(name, pending)
  }
  return pending
}

/**
 * Phosphor's icon `name`, drawn as any icon is (`size`, `weight`, …): `fallback` while it loads and when there's none
 * of that name.
 */
export function NamedIcon({ name, fallback = null, ...props }: IconProps & { name: string; fallback?: ReactNode }) {
  const [icon, setIcon] = useState<{ name: string; Icon: PhosphorIcon | undefined } | undefined>(() => loaded.has(name) ? { name, Icon: loaded.get(name) } : undefined)
  useEffect(() => {
    if (loaded.has(name)) return setIcon({ name, Icon: loaded.get(name) })
    let alive = true
    void loadIcon(name).then((Icon) => { if (alive) setIcon({ name, Icon }) })
    return () => { alive = false }
  }, [name])
  const Icon = icon?.name === name ? icon.Icon : undefined
  return Icon ? <Icon {...props} /> : <>{fallback}</>
}
