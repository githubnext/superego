// Settings → Models & Providers → Favourite models: the favourite models, which every model menu lists first. Dragged
// (or moved with ⌥↑ and ⌥↓ on the handle) into their order, unstarred, and added from a model menu (ModelList).
import type { ModelCatalog, SectionInfo } from '@superegotools/protocol'
import { useMethod } from '../client.ts'
import { useRegistry } from '../registry.tsx'
import { ModelList, type ListedModel } from './model-list.tsx'

export function ModelFavourites({ target, section }: { target: string; section: SectionInfo }) {
  const dispatch = useRegistry().router.dispatch
  const given = ((section.data as { favourites?: ListedModel[] } | null)?.favourites) ?? []
  const said = JSON.stringify(section.data ?? null)
  // The models to add from: listed once, and again as the favourites change (a provider signed in or out, say); the
  // last list shown at once as it's drawn again (useMethod keeps it), not Loading… until it's asked afresh.
  const models = useMethod<ModelCatalog>(target, 'agent.models', {}, { refresh: said })
  const unlisted = models.error && !models.data ? `Couldn't list the models: ${models.error.message}` : undefined
  return (
    <ModelList given={given} catalog={models.data} unlisted={unlisted} words={{ add: 'Add a favourite…', saved: 'the favourites', remove: 'Unstar' }}
      onSave={(values) => dispatch('settings.set', { key: 'agent.favourites', value: values }, { machine: target, source: 'settings' })} />
  )
}
