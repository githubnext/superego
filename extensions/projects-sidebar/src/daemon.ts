// projects-sidebar, daemon half: a project's lead started on request (`projects-sidebar.startLead`, the sidebar's "no
// lead yet"), and one started for each project made on this machine, unless the setting says not to. The lead is a
// thread with the project's default profile, at the project's first path here, remembered as its lead (the
// `leadThread` project setting Lead declares).
import { defineAction, defineDaemonExtension, type DaemonApi } from '@superego/daemon'
import { obj, RpcError, str, type Project, type ThreadInfo } from '@superego/protocol'
import { about, LEAD_THREAD, START_LEAD, START_ON_CREATE } from './shared.ts'

export default defineDaemonExtension({
  ...about,
  settings: [{
    id: 'projects-sidebar', title: 'Projects sidebar',
    settings: [{
      key: START_ON_CREATE, title: 'Start a lead in a new project',
      description: "A thread on the project's default profile, as soon as the project is made.",
      default: true, type: { type: 'boolean' },
    }],
  }],
  setup(superego) {
    superego.action(defineAction({
      id: START_LEAD, title: "Start a project's lead", expose: ['ui'],
      description: "Start a thread on a project's default profile (`id`), at its first folder on this machine, and remember it as the project's lead.",
      params: obj({ id: str() }),
      run: ({ id }) => startLead(superego, superego.projects.get(id)),
    }))
    superego.projects.onCreated(async (project) => {
      if (superego.settings.get<boolean>(START_ON_CREATE) === false) return
      await startLead(superego, project)
    })
  },
})

/** A thread on the project's default profile, remembered as its lead (unless a Lead's own start already named one). */
export async function startLead(superego: DaemonApi, project: Project): Promise<ThreadInfo> {
  const cwd = project.paths[0]
  if (!cwd) throw new RpcError('invalid', `${project.name} has no folder on this machine`)
  const thread = await superego.threads.start({ cwd })
  await superego.projects.update(project.id, { settings: { [LEAD_THREAD]: thread.id } })
  return thread
}
