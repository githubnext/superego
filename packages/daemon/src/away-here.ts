// What this daemon's own threads are to the threads that aren't at hand (away/local.ts's `Here`): started here when they
// can't be, or needn't be, anywhere else.
import { JOBS } from '@superegotools/protocol'
import type { Here } from './away/local.ts'
import type { ExtensionHost } from './extension-host.ts'
import { projectRootOf } from './git.ts'
import type { Host } from './host.ts'
import type { Threads } from './threads.ts'

export function awayHere(host: Host, { threads, extensions }: { threads: Threads; extensions: ExtensionHost }): Here {
  const publish = host.values.core(JOBS, {})
  return {
    id: host.machine.id,
    start: (params) => threads.startOnce(params),
    async projectOf(cwd) {
      const root = await projectRootOf(host.folderOf(cwd))
      await host.projects.discover(root).catch((error: Error) => console.error(`Projects: looking at ${root}: ${error.message}`))
      return threads.projectOf(root)
    },
    modelLabel: (model) => [...host.agent.catalog().models, ...extensions.menusSeen().flatMap((menu) => menu.models)].find((m) => m.value === model)?.label,
    extensionTitle: (name) => extensions.known(name)?.title ?? name,
    publish,
  }
}
