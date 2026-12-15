# Artifacts

Source-only experiment. Run `SUPEREGO_EXPERIMENTS=1 pnpm dev --fresh` and turn on Artifacts in Settings → Extensions & MCP.

**Artifacts 3** in the thread header lists the thread’s published items, most recently updated first. Choose a title
to reopen it beside the thread. Look in **···** when the title bar is crowded, or the thread sheet on a phone.
Closing a pane or marking a card Done or Dismissed leaves the list intact. Neither Project pages nor Cards is required.

## The tool

`publish_artifact { path | url, title, summary, preview? }`

- `path`: a file in the thread's folder (relative to it, or absolute but inside it; a symlink out of it is refused):
  an HTML page (`.html`, `.htm`), Markdown (`.md`, `.markdown`, `.mdx`), an image (PNG, JPEG, GIF, WebP, SVG) or a
  PDF, up to 16 MB (images 10 MB). Anything else is refused, saying what it takes.
- `url`: an `http` or `https` address (a dev server, a page on the web), instead of a path.
- `title`: a line; `summary`: a few sentences of Markdown.
- `preview`: an image file (a screenshot the agent took) shown on the card.

Publishing the same path (or address) again is a new **version** of the same card, not another: its title, summary
and preview are the new ones, and a card put off or done comes back. The tool answers what it published, or updated
to which version, and why a page has no preview when the still couldn't be taken.

When the agent loads Artifacts, it gets guidance to publish finished pieces only. Your format and design take priority.
The defaults favor Markdown for simple documents and self-contained HTML for visual comparisons or interactions.
The agent can combine a recommendation, an annotated comparison and checks you can tick off, or choose another form.
The prompt includes optional CSS for narrow panes and both color schemes. Superego doesn't inject styles into your page.
It asks the agent to check evidence and wording, preview both modes and try the controls when possible.

## The optional card

With Project pages enabled, the project’s Cards section also shows each artifact.

Kind `Artifact`, tone `artifact`; it doesn't wait on the user. Its face: the summary, a preview, and where it is
(its type and path or address).

| Artifact | Preview |
|---|---|
| an image | itself |
| a web page (`url`) | a still the user's app takes (`superego.pages.capture`, 1280×720, under the agent's rules: a local page, or a site allowed in the thread); none when no app is open or the site isn't allowed, said in the tool's answer |
| Markdown | its opening (front matter left out), up to 600 characters |
| an HTML file or a PDF | none of its own: the app takes stills of web addresses only. `preview` gives one |

Every preview is a copy among the thread's files (`<dataDir>/attachments/<thread>/artifacts/<key>-v<version>.<ext>`),
fitted to 640×400, so History shows a card as it was.

- **Open** shows it beside its thread (that thread shown, the pane given the keyboard): an HTML file or a web address
  in Browser, Markdown, an image or a PDF in the pane that opens such a file (the editor).
- **Done** ends it (kept in the deck's History). Later and Dismiss are the deck's own.
- A **reply** goes to the thread as a message, naming the artifact: `About “<title>” (<path>): <words>`.

## Under the hood

- `src/daemon.ts`: the tool; each thread's artifacts are its state (`superego.state`), published as the live value
  `artifacts.list` by thread (`Artifact[]`, oldest first), kept across restarts and gone with the thread.
- `src/ui.tsx`: `header.chips` and `superego.cards`, sharing pane opening (`faceOf`, `paneFor`).
- Tests: `test/daemon.test.ts` (the tool and the value, against a real daemon), `test/ui.test.ts` (the thread list, the card on a
  project's deck, Open, Done and a reply). `app/test/look.sh <dir> on-deck` shows one, with a still, and opened.
