// The core's project actions (`project.*`) and live values (PROJECTS, PROJECT_SETTINGS): this machine's projects
// (projects.ts), as windows, the command line and outside agents use them.
import { arr, bool, int, MACHINE_PROJECTS_DIR, nullable, obj, opt, PROJECT_SETTINGS, PROJECTS, RpcError, str, unknown, type Json, type Project, type ProjectFolder, type ProjectIconImage, type ProjectClone, type ProjectCloneTarget, type ProjectRecord } from '@superegotools/protocol'
import { defineAction } from './extension.ts'
import type { Host } from './host.ts'
import { cloneProject, cloneTarget } from './project-clone.ts'
import { checkFolder, makeFolder } from './project-folder.ts'

export function registerProjects(host: Host) {
  const { router, projects, folderOf } = host
  const setProjects = host.values.core(PROJECTS, projects.list() as unknown as Json)
  const setSettings = host.values.core(PROJECT_SETTINGS, [])
  // A change to a project changes the threads in it too (their project's name, its icon).
  const off = [
    projects.onChange(() => { setProjects(projects.list() as unknown as Json); host.changed() }),
    projects.onSettingsChange(() => setSettings(projects.settings() as unknown as Json)),
  ]
  const id = { id: str() }
  router.register(defineAction({
    id: 'project.list', title: 'List projects', expose: ['ui', 'cli', 'outside'],
    description: "This machine's projects: each one's id, name, icon, remote, settings and paths here. Their project files (.superego/project.json) are read again first.",
    async run(): Promise<Project[]> {
      projects.ok()
      await projects.refresh()
      return projects.list()
    },
  }))
  router.register(defineAction({
    id: 'project.get', title: 'Get a project', expose: ['ui', 'cli', 'outside'],
    description: 'A project, by `id`; or the one a folder (`path`) belongs to, null if none does.',
    params: obj({ id: opt(str()), path: opt(str()) }),
    async run({ id, path }): Promise<Project | null> {
      if (id && path) throw new RpcError('invalid', 'An id, or a path: not both')
      projects.ok()
      if (id) { await projects.refresh(); return projects.get(id) }
      return (await projects.of(folderOf(path))) ?? null
    },
  }))
  const image = opt(obj({ name: str(), data: str() }))
  router.register(defineAction({
    id: 'project.create', title: 'New project', expose: ['ui', 'cli'],
    description: "Make a project of a folder on this machine (`path`; in a repository, its main checkout): named `name` (else its .superego/project.json's, else the folder's), with `icon` (an emoji, an icon's name, or an image's full path) or `image` (an image sent whole: its file's `name`, its bytes in base64 `data`; up to 1 MB). Threads there belong to it. `apart`: projects (another machine's, with the same remote) it's to stay separate from, never joined to them by its remote. `create`: make the folder first if it isn't there (no repository), its missing parents only in the home folder.",
    params: obj({ path: str(), name: opt(str()), icon: opt(str()), image, apart: opt(arr(str())), create: opt(bool()) }),
    async run({ path, name, icon, image, apart, create }) {
      const folder = folderOf(path)
      if (create) await makeFolder(folder, path)
      return projects.create({ path: folder, ...(name ? { name } : {}), ...(icon ? { icon } : {}), ...(image ? { image } : {}), ...(apart?.length ? { apart } : {}) })
    },
  }))
  router.register(defineAction({
    id: 'project.folder', title: 'What a folder would be as a project', expose: ['ui', 'cli'],
    description: "A folder on this machine (`path`) as a project would take it: its root (its repository's main checkout, else the folder), its repository's remote (normalized) and `originUrl` (its origin as git has it, to clone it from), and the project it's in already here, if any. No folder there: `not_found` when project.create's `create` would make it, else `invalid` saying why.",
    params: obj({ path: str() }),
    async run({ path }): Promise<ProjectFolder> {
      const folder = folderOf(path)
      await checkFolder(folder, path)
      return projects.folder(folder)
    },
  }))
  router.register(defineAction({
    id: 'project.update', title: 'Change a project', expose: ['ui', 'cli'],
    description: "Rename a project (`name`), give it an `icon` (an emoji, an icon's name, or an image's full path; null or empty: none of yours, its project file's if it has one) or an `image` (sent whole, as project.create takes it), or change its `settings` (a key set to null: unset), the same on every machine, or this machine's own (`here`, for a setting each machine has its own of). What you set wins over its .superego/project.json. `conversation`: the project's conversation on this machine, a thread's id (null: none, until a thread on its conversation profile starts or runs at its top level).",
    params: obj({ ...id, name: opt(str()), icon: opt(nullable(str())), image, settings: opt(obj({}, { open: true })), here: opt(obj({}, { open: true })), conversation: opt(nullable(str())) }),
    run: ({ id, name, icon, image, settings, here, conversation }) => projects.update(id, {
      ...(name !== undefined ? { name } : {}), ...(icon !== undefined ? { icon } : {}), ...(image ? { image } : {}), ...(settings ? { settings: settings as Record<string, Json | null> } : {}),
      ...(here ? { here: here as Record<string, Json | null> } : {}), ...(conversation !== undefined ? { conversation } : {}),
    }),
  }))
  router.register(defineAction({
    id: 'project.pin', title: 'Pin a pane to a project', expose: ['ui', 'cli'],
    description: "Pin a pane to a project, last of its pins on its Project page, the same on every machine: a pane of `kind` with `params` (as pane.open takes them), titled `title`. One of the same kind and params pinned already stays where it is (retitled, with a `title`). The project after.",
    params: obj({ ...id, kind: str({ minLength: 1 }), params: opt(unknown()), title: opt(str()) }),
    run: ({ id, kind, params, title }) => projects.pin(id, { kind, ...(params !== undefined ? { params: params as Json } : {}), ...(title ? { title } : {}) }),
  }))
  router.register(defineAction({
    id: 'project.unpin', title: 'Unpin a pane from a project', expose: ['ui', 'cli'],
    description: 'Take a pin (`pin`, its id) off a project, on every machine. The project after.',
    params: obj({ ...id, pin: str() }),
    run: ({ id, pin }) => projects.unpin(id, pin),
  }))
  router.register(defineAction({
    id: 'project.movePin', title: "Move a project's pin", expose: ['ui', 'cli'],
    description: "Move a project's pin (`pin`, its id) to `to` among its pins, from 0 (past the end: last), on every machine. The project after.",
    params: obj({ ...id, pin: str(), to: int({ minimum: 0 }) }),
    run: ({ id, pin, to }) => projects.movePin(id, pin, to),
  }))
  router.register(defineAction({
    id: 'project.icon', title: "A project's icon image", expose: ['ui'],
    description: "A project's icon, when it's an image (`Project.icon` is its path on this machine, which a window can't read): `{ type, data }`, its MIME type and its bytes in base64. Up to 1 MB.",
    params: obj(id),
    run: ({ id }): Promise<ProjectIconImage> => projects.iconImage(id),
  }))
  router.register(defineAction({
    id: 'project.addPath', title: 'Add a path to a project', expose: ['ui', 'cli'],
    description: 'Add a folder on this machine (`path`; in a repository, its main checkout) to a project: threads there belong to it.',
    params: obj({ ...id, path: str() }),
    run: ({ id, path }) => projects.addPath(id, folderOf(path)),
  }))
  router.register(defineAction({
    id: 'project.removePath', title: 'Remove a path from a project', expose: ['ui', 'cli'],
    description: "Take a path off a project on this machine; threads there are outside any project from then on. Its last path can't go: remove the project instead.",
    params: obj({ ...id, path: str() }),
    run: ({ id, path }) => projects.removePath(id, folderOf(path)),
  }))
  router.register(defineAction({
    id: 'project.remove', title: 'Remove a project', expose: ['ui', 'cli'],
    description: "Remove a project from this machine. Its threads stay, outside any project; a repository's .superego/project.json doesn't make it one again here until it's added back. `deleteFolders`: also permanently delete the project's folder(s) on disk (default false).",
    params: obj({ ...id, deleteFolders: opt(bool()) }),
    async run({ id, deleteFolders }) {
      await projects.remove(id, deleteFolders ? {
        deleteFolders: true,
        workingRoots: () => [...host.mounted.values()]
          .filter((m) => m.live?.run)
          .flatMap((m) => [m.meta.root, m.meta.cwd].filter((p): p is string => Boolean(p))),
      } : undefined)
      return null
    },
  }))
  router.register(defineAction({
    id: 'project.records', title: "Projects as machines share them", expose: ['ui'],
    description: "This machine's projects as another machine takes them in (project.join): what the user said of each, an icon's image with it, not their paths.",
    run: (): Promise<ProjectRecord[]> => projects.records(),
  }))
  router.register(defineAction({
    id: 'project.join', title: "Join another machine's project", expose: ['ui', 'cli'],
    description: "Take in a project of another machine's (`project`, as its project.records gives it): kept in step with this machine's of the same id (the newer kept); with `path`, a folder here added to it (made here if need be); else joined by its remote, by a project or folders here with exactly that remote. The project here after, or null.",
    params: obj({ project: obj({}, { open: true }), path: opt(str()) }),
    run: async ({ project, path }) => (await projects.join(project as unknown as ProjectRecord, path ? folderOf(path) : undefined)) ?? null,
  }))
  const projectsDir = () => host.settings.get<string>(MACHINE_PROJECTS_DIR) ?? ''
  router.register(defineAction({
    id: 'project.cloneTarget', title: 'Where a project would be cloned', expose: ['ui', 'cli'],
    description: "Where project.clone would put a project named `name` (cloned from `url`, its remote `remote`; `id`: its id) on this machine: `{ path, dir, configured, existing? }`. `path`: the folder, full; given, `~` expanded; else in `dir`, the machine.projectsDir setting (`configured`), else the folder most projects here are in, else home, named as git clone would. `existing`: something's there: `same-repo`, a checkout of it (project.clone takes it as it is), else `conflict`.",
    params: obj({ name: str(), url: opt(str()), remote: opt(str()), id: opt(str()), path: opt(str()) }),
    run: ({ name, url, remote, id, path }): Promise<ProjectCloneTarget> => cloneTarget(projects, projectsDir(), {
      name, ...(url ? { url } : {}), ...(remote ? { remote } : {}), ...(id ? { id } : {}), ...(path ? { path } : {}),
    }),
  }))
  router.register(defineAction({
    id: 'project.clone', title: "Clone another machine's project here", expose: ['ui', 'cli'],
    description: "Clone another machine's project here: `url` (its origin, as project.folder's `originUrl` says) into `path` (else where project.cloneTarget says), joined to `project` (as project.records gives it: its id, name, icon and settings). A checkout of it there already is joined as it is (`attached`); anything else there is refused. git never asks for credentials: a clone that needs them fails. `{ project, path, attached }`.",
    params: obj({ project: obj({}, { open: true }), url: str(), path: opt(str()) }),
    run: ({ project, url, path }): Promise<ProjectClone> => cloneProject(projects, projectsDir(), { project: project as unknown as ProjectRecord, url, ...(path ? { path } : {}) }),
  }))
  router.register(defineAction({
    id: 'project.unjoin', title: "Undo joining a project by its remote", expose: ['ui', 'cli'],
    description: "Undo a project's join by remote on this machine (`Project.joined`): a project here before is its own again, never joined to that one by remote again; folders that joined go back to no project. The project here after, or null.",
    params: obj(id),
    run: async ({ id }) => (await projects.unjoin(id)) ?? null,
  }))
  return () => { for (const stop of off) stop() }
}
