// The daemon: Electron's binary run as Node, started detached by the app or `superego`, so agents outlive the app. Built
// as daemon-main.js, which the app's daemon.js runs from a snapshot of the build (see @superegotools/app's daemon.ts).
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { serveDaemon } from '@superegotools/daemon'
import { machineHub } from '@superegotools/client'
// Every bundled extension, by its daemon half, in the order the window lists their UI halves. One whose work is all in
// the window is here by its `about` alone, so this machine knows it from the start, window or not: its pane kinds told
// to agents (links' and focus'), its switch in Settings, a profile doing without it. All but the sidebar
// (`threads`, required, whose name is the core's namespace: nothing to switch or do without). Whether each is required
// or optional is its own declaration (`about`), not decided here.
import agentUi from '@superegotools/agent-ui/daemon'
import { claudeAgent } from '@superegotools/claude-agent/daemon'
import { antigravityAgent } from '@superegotools/antigravity-agent/daemon'
import superegoAgent from '@superegotools/superego-agent/daemon'
import artifacts from '@superegotools/artifacts/daemon'
import files from '@superegotools/files/daemon'
import git from '@superegotools/git/daemon'
import github from '@superegotools/github/daemon'
import images from '@superegotools/images/daemon'
import canvas from '@superegotools/canvas/daemon'
import { about as links } from '@superegotools/links/shared'
import { about as mermaid } from '@superegotools/mermaid/shared'
import mcpServers from '@superegotools/mcp-servers/daemon'
import mentions from '@superegotools/mentions/daemon'
import { about as schedulesPage } from '@superegotools/schedules-page/shared'
import schedules from '@superegotools/schedules/daemon'
import processes from '@superegotools/processes/daemon'
import { skillsExtension } from '@superegotools/skills/daemon'
import { SKILL_DIR } from '@superegotools/cli/skill'
import { APP_PROFILES_DIR } from '@superegotools/profiles'
import suggestions from '@superegotools/suggestions/daemon'
import tasks from '@superegotools/tasks/daemon'
import terminal from '@superegotools/terminal/daemon'
import threadReports from '@superegotools/thread-reports/daemon'
import threadTools from '@superegotools/thread-tools/daemon'
import { about as unread } from '@superegotools/unread/shared'
import { about as focus } from '@superegotools/focus/shared'
import browser from '@superegotools/browser/daemon'
import worktrees from '@superegotools/worktrees/daemon'
import app from '../superego.config.ts'

const experiments = process.env.SUPEREGO_EXPERIMENTS === '1' ? [
  (await import('@superegotools/cards/shared')).about,
  (await import('@superegotools/project-pages/shared')).about,
] : []

// The window's build, for Web access: next to this file once built (out/main → out/renderer); from source, the last build.
const webRoot = [join(import.meta.dirname, '../renderer'), join(import.meta.dirname, '../out/renderer')].find((dir) => existsSync(join(dir, 'index.html')))

// The skills extension offers the app's own `superego` skill (out/skill once built), beside those in ~/.agents/skills.
const skills = skillsExtension({ own: [SKILL_DIR] })
// Claude Agent threads get it too, as a plugin for their Claude Code.
const claude = claudeAgent({ skills: [SKILL_DIR] })

// The daemon links to the machines this computer reaches (the same list the app and `superego machines` keep), to serve
// them to browsers and agents (see the daemon's relay.ts).
serveDaemon({
  app, defaultCwd: homedir(), extensions: [
    // After archive vetoes, wait for owned shells to exit before checking the checkout.
    terminal, worktrees, agentUi, claude, antigravityAgent(), superegoAgent, artifacts, files, git, github, images, links, mcpServers, mentions, mermaid, processes, schedules, schedulesPage, skills, canvas, suggestions, tasks, threadTools, threadReports, unread, focus, ...experiments, browser,
  ], ...(webRoot ? { webRoot } : {}),
  // The profiles that ship with the app (out/profiles once built), after the user's own.
  appProfiles: APP_PROFILES_DIR,
  reach: (dataDir, self) => machineHub({ app, dataDir, self }),
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
