// Every bundled extension's UI half. Whether each is required or optional is its own declaration (`about`), not decided
// here; Threads, required, comes first.
import { mountApp } from '@superegotools/app/ui'
import agentUi from '@superegotools/agent-ui/ui'
import claudeAgent from '@superegotools/claude-agent/ui'
import antigravityAgent from '@superegotools/antigravity-agent/ui'
import superegoAgent from '@superegotools/superego-agent/ui'
import artifacts from '@superegotools/artifacts/ui'
import files from '@superegotools/files/ui'
import git from '@superegotools/git/ui'
import github from '@superegotools/github/ui'
import images from '@superegotools/images/ui'
import canvas from '@superegotools/canvas/ui'
import links from '@superegotools/links/ui'
import mermaid from '@superegotools/mermaid/ui'
import processes from '@superegotools/processes/ui'
import mcpServers from '@superegotools/mcp-servers/ui'
import mentions from '@superegotools/mentions/ui'
import schedulesPage from '@superegotools/schedules-page/ui'
import schedules from '@superegotools/schedules/ui'
import skills from '@superegotools/skills/ui'
import suggestions from '@superegotools/suggestions/ui'
import tasks from '@superegotools/tasks/ui'
import terminal from '@superegotools/terminal/ui'
import threads from '@superegotools/threads/ui'
import unread from '@superegotools/unread/ui'
import focus from '@superegotools/focus/ui'
import browser from '@superegotools/browser/ui'
import worktrees from '@superegotools/worktrees/ui'
import app from '../../superego.config.ts'

const experiments = process.env.SUPEREGO_EXPERIMENTS === '1' ? [
  (await import('@superegotools/cards/ui')).default,
  (await import('@superegotools/project-pages/ui')).default,
] : []

mountApp(app, { extensions: [threads, worktrees, agentUi, claudeAgent, antigravityAgent, superegoAgent, artifacts, files, git, github, images, links, mcpServers, mentions, mermaid, processes, schedules, schedulesPage, skills, canvas, suggestions, tasks, terminal, unread, focus, ...experiments, browser] })
