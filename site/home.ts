// The home page: a short letter saying what Superego is and who it's for, the window under it, then one piece of work
// followed from asking to merging, each step with the screenshot that shows it, then what else comes with it and the
// extension API it's built on. The pictures are look.sh scenes in the showcase project (site/shots.sh), light and dark,
// in site/shots/; `shots` here names them with their sizes.

type Shot = { name: string; width: number; height: number; alt: string }

const shots = {
  projects: { name: 'projects', width: 1920, height: 1200, alt: "The Superego window: the sidebar with each project and what it's doing, a project's conversation asking two questions, and its board of the work beside it" },
  draft: { name: 'draft', width: 1920, height: 1200, alt: "A project's conversation before its first message, with three suggested ways to start under the message box" },
  lead: { name: 'lead', width: 1920, height: 1200, alt: "A project's conversation with its lanes' reports, its lanes under it in the sidebar, and its board beside it" },
  board: { name: 'board', width: 760, height: 1400, alt: 'The board: what landed above the Now line, lanes branching off below it, one asking a question with its options, two on other machines, one ready to land' },
  question: { name: 'question', width: 1920, height: 1327, alt: "A decision at the end of a project's conversation, with three options, answered there and on the board at once" },
  phone: { name: 'phone', width: 1206, height: 2622, alt: 'The sidebar on a phone' },
  browser: { name: 'browser', width: 1920, height: 1179, alt: 'The agent working through a page in the browser pane: each step a thumbnail, and a question when the page needs you to sign in' },
} satisfies Record<string, Shot>

/** One piece of work, start to finish: each step's title, what it says, and its picture (`side`: beside the words). */
type Step = { title: string; body: string; shot?: Shot; side?: boolean; extra?: Shot }

const steps: Step[] = [
  {
    title: 'Open a project',
    body: `<p>A project is a repository, on this computer or on any machine you reach over ssh. Click it to open its <b>conversation</b>, where you talk to one agent about the whole project. That agent doesn't write the code itself. It plans, starts other agents to do the work, and keeps track of them.</p>
<p>Before your first message, it suggests where to start, from what's unfinished in the repository.</p>`,
    shot: shots.draft,
  },
  {
    title: 'Say what you want',
    body: `<p>“Let's get Hamster Farm out: a seed shop, breeding, and publish it on itch.io.” Hamster Farm splits that into <b>lanes</b>: one agent per piece, each in its own git worktree on its own branch, a few at a time. Each lane reports back when it finishes, fails or has a question.</p>`,
    shot: shots.lead,
  },
  {
    title: 'Keep an eye on the board',
    body: `<p>Beside the conversation is its <b>board</b>: the plan drawn as a git graph. What has merged sits above <b>Now</b>. Lanes at work branch off below it, each saying what it's doing right now: testing, pushing, deploying.</p>
<p>Lanes can run on your other machines too (“start it on workbox”). They show up here the same way, with that machine's name.</p>`,
    shot: shots.board,
    side: true,
  },
  {
    title: 'Answer when it asks',
    body: `<p>When the project or a lane needs a decision, the question waits on the board with its options, and in the conversation. Answer it in either place and it's gone from both. Or answer from your phone.</p>`,
    shot: shots.question,
    extra: shots.phone,
  },
  {
    title: 'Look at it',
    body: `<p>The agent opens the game in a browser beside the thread, clicks through it, and shows you each step. It asks before it goes to a site beyond your machine, and you can take the page back at any time.</p>
<p>For anything visual, it can put its ideas on a canvas as pictures: you circle, draw on and pin notes to them, and send them back as one message.</p>`,
    shot: shots.browser,
  },
  {
    title: 'Merge when it’s good',
    body: `<p>A lane that's done <b>lands</b>: its branch goes onto your main branch as a fast-forward, in your own checkout. It won't land one over uncommitted changes, and it doesn't push. Want to OK each one first? Tell it so, and it waits for you on the board. Or press Land yourself.</p>`,
  },
]

const alsoIn: [string, string][] = [
  ['Your models', 'Claude, GPT and others, with your own API keys or your ChatGPT subscription. Or your Claude Code.'],
  ['Every machine', 'Projects on any machine you reach over ssh, in the same sidebar. A daemon on each keeps work going with the window closed.'],
  ['Phone and browser', 'The same window, over Tailscale or your own network.'],
  ['Servers and tests', 'Dev servers and test runs the agent starts. It hears when one finishes or fails.'],
  ['Schedules', '“Check CI every 30 minutes”, “remind me at 9”.'],
  ['Pull requests', 'Their checks and reviews beside the thread. The agent hears when a check fails.'],
  ['Changes, files, terminal', 'The diff, an editor and a shell, beside the thread.'],
  ['Questions and forms', 'The agent asks with options, and shows tables and small dashboards of its own.'],
  ['MCP servers', 'Linear, GitHub, Sentry and the like, signed in to once per machine.'],
  ['The Superego agent', 'At the foot of the sidebar. Ask it how the app works, or to change a setting. Other work it hands to a new thread.'],
]

/** A screenshot in both themes, the dark one when the page is dark. */
function picture(o: { base: string }, shot: Shot, className = 'shot') {
  const src = (theme: string) => `${o.base}shots/${shot.name}-${theme}.webp`
  return `<figure class="${className}"><picture><source media="(prefers-color-scheme: dark)" srcset="${src('dark')}"><img src="${src('light')}" alt="${shot.alt}" width="${shot.width}" height="${shot.height}" loading="lazy"></picture></figure>`
}

export function homeBody(o: { base: string; download: string; repo: string }) {
  const step = (s: Step, i: number) => `<section class="step${s.side ? ' side' : ''}">
<div class="words">
<h2><span class="n">${i + 1}</span>${s.title}</h2>
${s.body}
</div>
${!s.shot ? '' : s.extra ? `<div class="pair">${picture(o, s.shot)}${picture(o, s.extra, 'shot phone')}</div>` : picture(o, s.shot, s.side ? 'shot tall' : 'shot')}
</section>`
  const command = (text: string) => `<div class="command"><code>${text}</code></div>`
  const latest = `${o.download}/download`
  return `<main class="home">
<div class="letter">
<h1>Superego</h1>
<p class="deck">A desktop app for working with coding agents, so you don’t have to invent how to work with coding agents.</p>
<p>Instead of juggling a dozen terminals, stray git worktrees, a browser and whatever shell scripts you wrote last Tuesday: open a project, say what you want, and let it split the work across agents running side by side.</p>
<p>Stay zoomed out on the overview (or your phone) while it’s going well. Drop into the diff, the built-in browser or a screenshot you can draw on when the details matter. Merge when it’s good.</p>
<p class="links"><span class="download"><a class="button" href="#install">All downloads</a><small id="mac-format" hidden>Apple Silicon ZIP</small></span><a id="all-downloads" href="#install" hidden>All downloads</a><a href="${o.base}docs/">Docs</a><a href="${o.repo}">GitHub</a></p>
<p class="byline">macOS, Linux &amp; Windows (WSL) · Claude, GPT, any model · Your other machines over ssh · <span>By <a href="https://github.com/mikker"><img src="${o.base}mikker.png" alt="" width="20" height="20">mikker</a> at <a href="https://githubnext.com"><img src="${o.base}githubnext.png" alt="" width="20" height="20">GitHub Next</a></span></p>
</div>

${picture(o, shots.projects, 'shot hero')}

<section class="install" id="install">
<h2>Install</h2>
<p id="release-error" role="status"></p>
<div class="platforms">
<div class="platform">
<h3>Mac (Apple Silicon)</h3>
<p>Unzip Superego and move it to Applications. It updates itself.</p>
<p class="actions"><a id="mac-zip" href="${o.download}">Find the ZIP on GitHub</a> · <a href="${o.base}docs/#install">Install notes</a></p>
</div>
<div class="platform" id="linux">
<h3>Linux</h3>
<p>Self-updating AppImage (needs FUSE) or <code>.tar.gz</code>.</p>
<p id="linux-assets" role="status"></p>
<p class="actions"><a href="${o.download}">GitHub release</a> · <a href="${o.base}docs/#superego-on-linux">Install notes</a></p>
</div>
<div class="platform wide">
<h3>Quick install</h3>
<p>Homebrew (Mac)</p>
${command('brew install --cask mikker/tap/superego')}
<template id="terminal">
<p></p>
${command('curl -fsSL https://githubnext.github.io/superego/install.sh | bash')}
</template>
</div>
<div class="platform wide" id="windows">
<h3>Windows (WSL)</h3>
<p>The installer sets up WSL, installs the Linux app inside it and adds Superego to the Start menu.</p>
<p id="wsl-status" role="status"></p>
<template id="powershell">
${command(`irm ${latest}/install-wsl.ps1 | iex`)}
</template>
<p class="actions"><a href="${o.download}">GitHub release</a> · <a href="${o.base}docs/#superego-on-windows-wsl">Requirements, projects &amp; uninstall</a></p>
</div>
</div>
</section>

<h2 class="day">A piece of work, from asking to merging</h2>
${steps.map(step).join('\n')}

<section class="also">
<h2>Also in the box</h2>
<dl class="grid">
${alsoIn.map(([t, d]) => `<div><dt>${t}</dt><dd>${d}</dd></div>`).join('\n')}
</dl>
</section>

<section class="yours">
<h2>Built on its own extension API</h2>
<p>A project's conversation and its board, the browser, the canvas and the Superego agent are built on the same extension API yours would be. Change how one works, or ask an agent to make you a new one. Keep it to yourself, or commit it to the repository so your team gets it too.</p>
<p><a href="${o.base}docs/profiles/">Profiles</a> · <a href="${o.base}docs/extensions/">Extensions</a></p>
</section>

<footer class="closing">
<figure class="shot"><img src="${o.base}footer.webp" alt="Superego — Make your own agent harness" width="1600" height="900" loading="lazy"></figure>
</footer>
</main>
<script type="module">
import { downloads } from '${o.base}downloads.js'
downloads()
</script>`
}
