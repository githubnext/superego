// The tuner's specimens (tuner.tsx): the package's components, live, and app.css's atoms as the app marks them up,
// drawn once per side. Overlays (menus, popovers, tooltips, dialogs) are drawn still, as the playground's stage draws
// them, so they're in view on both sides while a value moves; a live menu is there to open too. Each is a `Spec`,
// named, which a token's hover lights where it reaches.
import { useState, type ReactNode } from 'react'
import type { Status } from '@superegotools/protocol'
import {
  ArchiveIcon, ArrowUpIcon, Button, CaretDownIcon, CaretRightIcon, ClockIcon, ColourSwatches, CopyIcon, DotsThreeIcon, FileTextIcon,
  FolderSimpleIcon, FontPicker, GearSixIcon, GitBranchIcon, Glyph, IconButton, Keycaps, List, ListItem, MachineName, MagnifyingGlassIcon,
  Menu, NamedIcon, PaperclipIcon, PencilSimpleIcon, PlusIcon, Panel, ProviderMark, PushPinIcon, SegmentedControl, Select, Slider,
  StarIcon, StatusGlyph, StatusWord, SuperegoMark, Switch, TerminalIcon, TextArea, TextField, WrenchIcon, XIcon, type GlyphShape,
} from '../src/index.ts'

/** A specimen: what it is (`name`), whose (`from`: the package's, or app.css's), and itself. */
export function Spec({ name, from = 'ui', wide, children }: { name: string; from?: 'ui' | 'app'; wide?: boolean; children: ReactNode }) {
  return (
    <figure className={`tn-spec ${wide ? 'tn-spec--wide' : ''}`} data-specimen={name}>
      <div className="tn-spec__body">{children}</div>
      <figcaption className="tn-spec__name">{name}{from === 'app' && <span className="tn-spec__from">app.css</span>}</figcaption>
    </figure>
  )
}

const noop = () => {}

// ── Buttons ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function Buttons() {
  return (
    <>
      <Spec name="Button" wide>
        <div className="tn-inline">
          <Button>Cancel</Button><Button variant="primary">Save</Button><Button variant="danger">Delete</Button><Button variant="ghost">Show more</Button>
          <Button><PlusIcon aria-hidden /> New thread</Button><Button variant="primary"><GitBranchIcon aria-hidden /> Merge</Button>
        </div>
        <div className="tn-inline">
          <Button disabled>Cancel</Button><Button variant="primary" disabled>Save</Button><Button variant="danger" disabled>Delete</Button>
        </div>
      </Spec>
      <Spec name="IconButton">
        <div className="tn-inline">
          <IconButton label="Add" tooltip={false}><PlusIcon aria-hidden /></IconButton>
          <IconButton label="Rename" tooltip={false}><PencilSimpleIcon aria-hidden /></IconButton>
          <IconButton label="Copy" tooltip={false}><CopyIcon aria-hidden /></IconButton>
          <IconButton label="Settings" tooltip={false}><GearSixIcon aria-hidden /></IconButton>
        </div>
      </Spec>
      <Spec name="Quiet icon buttons" from="app" wide>
        <div className="tn-inline tn-labelled">
          <span className="titlebar__title"><button className="superego-button superego-button--ghost superego-icon-button titlebar__action" aria-label="Pin"><PushPinIcon aria-hidden /></button><small>titlebar</small></span>
          <span><button className="superego-button superego-button--ghost superego-icon-button pane-toolbar__more-button" aria-label="More"><DotsThreeIcon aria-hidden /></button><small>toolbar ···</small></span>
          <span><button className="superego-button superego-button--ghost superego-icon-button titlebar__more-button" aria-label="More"><DotsThreeIcon aria-hidden /></button><small>titlebar ···</small></span>
          <span><button className="panes__close" aria-label="Close"><XIcon aria-hidden /></button><small>pane tab</small></span>
          <span><button className="superego-button superego-button--ghost superego-icon-button queued-row__action" aria-label="Remove"><XIcon aria-hidden /></button><small>queued row</small></span>
          <span><button className="pane-header__button">Open</button><small>pane-header</small></span>
        </div>
      </Spec>
    </>
  )
}

// ── Fields ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function Fields() {
  const [model, setModel] = useState<string | null>('opus')
  return (
    <>
      <Spec name="TextField">
        <div className="tn-stack">
          <TextField aria-label="Name" defaultValue="Fox & Rhino" />
          <TextField aria-label="Search" placeholder="Search threads" />
          <TextField aria-label="Focused" defaultValue="Focused" className="tn-focused" />
          <TextField aria-label="Disabled" defaultValue="workbox" disabled />
        </div>
      </Spec>
      <Spec name="Select">
        <div className="tn-stack">
          <Select aria-label="Model" value={model} onChange={setModel} options={[{ value: 'opus', label: 'Claude Opus' }, { value: 'gpt', label: 'GPT-5' }]} />
          <Select aria-label="Mixed" value={null} placeholder="Mixed" onChange={noop} options={[{ value: 'a', label: 'A' }]} />
        </div>
      </Spec>
      <Spec name="TextArea">
        <div className="tn-well"><TextArea aria-label="Prompt" placeholder="Ask for anything…" maxRows={3} /></div>
      </Spec>
      <Spec name="Title field" from="app">
        <input className="titlebar__field tn-focused tn-title-field" defaultValue="Parse the bank's dates" aria-label="Title" />
      </Spec>
      <Spec name="Dialog search">
        <div className="tn-frame"><input className="superego-dialog__search" placeholder="Go to…" aria-label="Go to" /></div>
      </Spec>
      <Spec name="Colour field" from="app">
        <span className="color-field"><span className="color-field__swatch" style={{ background: 'var(--superego-accent)' }}><input type="color" aria-label="Colour" /></span><input className="superego-field" defaultValue="#1453ad" aria-label="Hex" /></span>
      </Spec>
    </>
  )
}

// ── Controls ────────────────────────────────────────────────────────────────────────────────────────────────────────

function Controls() {
  const [on, setOn] = useState(true)
  const [mode, setMode] = useState<'rendered' | 'live' | 'source'>('live')
  const [layout, setLayout] = useState<'list' | 'cards'>('list')
  const [volume, setVolume] = useState(0.4)
  const [steps, setSteps] = useState(3)
  const [colour, setColour] = useState(2)
  const [choice, setChoice] = useState('ask')
  return (
    <>
      <Spec name="Switch"><div className="tn-inline"><Switch label="On" checked={on} onChange={setOn} /><Switch label="Off" checked={!on} onChange={(v) => setOn(!v)} /><Switch label="Disabled" checked disabled onChange={noop} /></div></Spec>
      <Spec name="SegmentedControl">
        <div className="tn-stack">
          <SegmentedControl<typeof mode> label="Mode" value={mode} onChange={setMode} options={[{ value: 'rendered', label: 'Rendered' }, { value: 'live', label: 'Live' }, { value: 'source', label: 'Source' }]} />
          <SegmentedControl<typeof layout> label="Layout" value={layout} onChange={setLayout} options={[{ value: 'list', label: 'List', icon: FileTextIcon }, { value: 'cards', label: 'Folders', icon: FolderSimpleIcon }]} />
        </div>
      </Spec>
      <Spec name="Slider"><div className="tn-slider"><Slider label="Volume" min={0} max={1} value={volume} onChange={setVolume} /><Slider label="Thinking" min={0} max={5} step={1} value={steps} onChange={setSteps} /></div></Spec>
      <Spec name="ColourSwatches"><ColourSwatches value={colour} onPick={setColour} /></Spec>
      <Spec name="FontPicker"><FontPicker label="Font" value={null} onChange={noop} fonts={['Inter', 'Georgia', 'Menlo']} loadFonts={async () => ['Inter', 'Georgia', 'Menlo']} /></Spec>
      <Spec name="Choices" from="app" wide>
        <div className="choices" role="radiogroup" aria-label="When it asks">
          {[['ask', 'Ask each time', 'A question before it runs anything new.'], ['allow', 'Allow in this folder', 'Runs what it likes inside the project.'], ['never', 'Never', '']].map(([value, label, description]) => (
            <button key={value} type="button" role="radio" className="choice" aria-checked={choice === value} onClick={() => setChoice(value!)}>
              <span className="choice__mark" /><span className="choice__text"><span className="choice__label">{label}</span>{description && <span className="choice__description">{description}</span>}</span>
            </button>
          ))}
        </div>
      </Spec>
      <Spec name="Setting row" from="app" wide>
        <div>
          <div className="setting"><div className="setting__label">Send with ⌘↩<div className="settings__note">Return makes a new line.</div></div><div className="setting__control"><Switch label="Send with ⌘↩" checked onChange={noop} /></div></div>
          <div className="setting"><div className="setting__label">Theme</div><div className="setting__control"><span className="theme-swatch"><span className="theme-swatch__side" style={{ background: '#fff' }}><span style={{ background: '#1453ad' }} /><span style={{ background: '#a626a4' }} /></span><span className="theme-swatch__side" style={{ background: '#1d1d1f' }}><span style={{ background: '#2f67ba' }} /><span style={{ background: '#c792ea' }} /></span></span></div></div>
        </div>
      </Spec>
    </>
  )
}

// ── Overlays, still ─────────────────────────────────────────────────────────────────────────────────────────────────

function Overlays() {
  return (
    <>
      <Spec name="Menu">
        <div className="superego-menu" role="presentation">
          <div className="superego-menu__label">Thread</div>
          <div className="superego-menu__item"><span className="superego-menu__text">Rename</span><span className="superego-menu__hint">⌘R</span></div>
          <div className="superego-menu__item" data-highlighted=""><span className="superego-menu__text">Duplicate</span><span className="superego-menu__hint">⌘D</span></div>
          <div className="superego-menu__item" data-popup-open=""><span className="superego-menu__text">Move to</span><CaretRightIcon aria-hidden /></div>
          <div className="superego-menu__separator" />
          <div className="superego-menu__item"><span className="superego-menu__text">Unread first</span><span className="superego-menu__hint"><span className="superego-menu__check">✓</span></span></div>
          <div className="superego-menu__item" data-disabled=""><span className="superego-menu__text">Archive</span></div>
        </div>
      </Spec>
      <Spec name="Model picker" from="app">
        <div className="superego-popover model-picker__popover tn-narrow" role="presentation">
          <div className="model-picker__heading"><span className="model-picker__heading-title">Anthropic</span><span className="model-picker__badge">Signed in</span><span className="model-picker__badge model-picker__badge--signed-out">Signed out</span></div>
          <div className="model-picker__item" data-selected=""><ProviderMark provider="anthropic" size={14} /><span className="model-picker__label">Claude Opus</span><button className="model-picker__star is-on" aria-label="Favourite"><StarIcon weight="fill" aria-hidden /></button></div>
          <div className="model-picker__item" data-highlighted=""><ProviderMark provider="anthropic" size={14} /><span className="model-picker__label">Claude Sonnet<span className="model-picker__why">fast</span></span></div>
          <div className="model-picker__item is-unavailable"><ProviderMark provider="openai" size={14} /><span className="model-picker__label">GPT-5</span></div>
          <div className="model-picker__note">3 more need a key</div>
        </div>
      </Spec>
      <Spec name="Tooltip & Keycaps">
        <div className="tn-stack">
          <div className="superego-tooltip superego-tooltip--label"><span className="superego-tooltip__text">New thread</span><Keycaps keys="⌘N" /></div>
          <div className="superego-tooltip superego-tooltip--detail">{'parse-dates.ts\n~/dev/bank/src'}</div>
        </div>
      </Spec>
      <Spec name="HoverCard">
        <div className="superego-hover-card"><strong>Parse the bank's dates</strong><div className="tn-muted">Working · 4 minutes</div></div>
      </Spec>
      <Spec name="Popover">
        <div className="superego-popover" role="presentation"><div className="tn-pop"><strong>workbox</strong><span className="tn-muted">Connected · 3 threads working</span></div></div>
      </Spec>
      <Spec name="Menu, live">
        <Menu.Root>
          <Menu.Trigger render={<Button />}>Thread <CaretDownIcon aria-hidden /></Menu.Trigger>
          <Menu.Popup>
            <Menu.Item hint="⌘R">Rename</Menu.Item>
            <Menu.Item hint="⌘D">Duplicate</Menu.Item>
            <Menu.Separator />
            <Menu.Item disabled>Archive</Menu.Item>
          </Menu.Popup>
        </Menu.Root>
      </Spec>
    </>
  )
}

function Dialogs() {
  return (
    <>
      <Spec name="ConfirmDialog (alert)">
        <div className="superego-alert tn-still" role="presentation">
          <h2 className="superego-alert__title">Delete “Shoes”?</h2>
          <p className="superego-alert__message">Its file goes; this can't be undone.</p>
          <div className="superego-alert__actions"><Button>Cancel</Button><Button variant="danger">Delete</Button></div>
        </div>
      </Spec>
      <Spec name="PromptDialog (alert)">
        <div className="superego-alert tn-still" role="presentation">
          <h2 className="superego-alert__title">Rename canvas</h2>
          <input className="superego-field superego-alert__field" defaultValue="Shoes" aria-label="Name" aria-invalid />
          <p className="superego-alert__error">There's a “Shoes” already.</p>
          <div className="superego-alert__actions"><Button>Cancel</Button><Button variant="primary" disabled>Rename</Button></div>
        </div>
      </Spec>
      <Spec name="Dialog" wide>
        <div className="superego-dialog superego-dialog--small tn-still" role="presentation">
          <div className="superego-dialog__frame">
            <header className="superego-dialog__header"><h2 className="superego-dialog__title">Add an MCP server</h2><div className="superego-dialog__actions"><IconButton label="Close" tooltip={false} className="superego-dialog__close">✕</IconButton></div></header>
            <div className="superego-dialog__body"><p className="tn-muted">A body with room around it, and a footer.</p><TextField aria-label="URL" placeholder="https://mcp.linear.app/mcp" className="tn-wide" /></div>
            <footer className="superego-dialog__footer"><Button>Cancel</Button><Button variant="primary">Add</Button></footer>
          </div>
        </div>
      </Spec>
      <Spec name="Action sheet">
        <div className="superego-action-sheet tn-still tn-sheet" role="presentation">
          <div className="superego-action-sheet__group">
            <div className="superego-action-sheet__head"><p className="superego-action-sheet__title">Discard your changes?</p><p className="superego-action-sheet__message">Two files are unsaved.</p></div>
            <button className="superego-action-sheet__button superego-action-sheet__button--danger">Discard Changes</button>
          </div>
          <button className="superego-action-sheet__button superego-action-sheet__cancel">Keep Editing</button>
        </div>
      </Spec>
    </>
  )
}

// ── Lists & rows ────────────────────────────────────────────────────────────────────────────────────────────────────

function Rows() {
  const [chosen, setChosen] = useState('canvas')
  return (
    <>
      <Spec name="List & ListItem">
        <List className="tn-list" aria-label="Threads">
          {([['inbox', 'Inbox', 'done', '2m'], ['canvas', 'Rename the canvas', 'working', 'now'], ['notes', 'Release notes', 'question', '1h']] as const).map(([id, title, shape, when]) => (
            <ListItem key={id} selected={chosen === id} leading={<Glyph shape={shape} />} trailing={when} onClick={() => setChosen(id)}>{title}</ListItem>
          ))}
        </List>
      </Spec>
      <Spec name="Panel">
        <Panel className="tn-files" title="Files" actions={<IconButton label="Add" tooltip={false}><PlusIcon aria-hidden /></IconButton>}>
          <List aria-label="Files"><ListItem leading={<FolderSimpleIcon aria-hidden />}>packages</ListItem><ListItem leading={<FileTextIcon aria-hidden />} trailing="2 KB">README.md</ListItem></List>
        </Panel>
      </Spec>
      <Spec name="Tool row" from="app" wide>
        <div className="steps tn-rows">
          <div className="row"><WrenchIcon className="row__icon" size={14} aria-hidden /><span className="row__label">Read</span><span className="row__arg">packages/ui/src/tokens.ts</span><span className="row__meta">114 lines</span><CaretRightIcon className="row__chevron" size={10} weight="bold" aria-hidden /></div>
          <div className="row"><PencilSimpleIcon className="row__icon" size={14} aria-hidden /><span className="row__label">Edit</span><span className="row__arg">styles.css</span><span className="row__meta"><span className="diff-size"><span className="stat--add">+12</span> <span className="stat--del">−3</span></span></span></div>
          <div className="row"><TerminalIcon className="row__icon" size={14} aria-hidden /><span className="row__label row__summary">Ran 4 commands</span><span className="row__failed">1 failed</span></div>
        </div>
      </Spec>
      <Spec name="Home row" from="app">
        <div className="tn-list">
          <div className="home-row"><button className="home-row__button"><span className="home-row__glyph"><Glyph shape="question" /></span><span className="home-row__text"><span className="home-row__title">Ship the catalog</span><span className="home-row__detail">Asks: which radius?</span></span><span className="home-row__meta">4m</span></button><button className="home-row__action">Answer</button></div>
        </div>
      </Spec>
      <Spec name="Queued row" from="app">
        <div className="tn-list"><div className="queued-row"><ClockIcon aria-hidden /><span className="queued-row__text">Then run the smoke tests</span><span className="queued-row__when">next</span><button className="superego-button superego-button--ghost superego-icon-button queued-row__action" aria-label="Remove"><XIcon aria-hidden /></button></div></div>
      </Spec>
      <Spec name="Ask options" from="app" wide>
        <div className="ask-options">
          <button className="ask-option is-active"><span className="ask-option__key">⌃1</span><span className="ask-option__text"><span className="ask-option__label">Use 8px everywhere</span><span className="ask-option__description">One radius for rows and menus.</span></span></button>
          <button className="ask-option"><span className="ask-option__key">⌃2</span><span className="ask-option__text"><span className="ask-option__label">Keep 6px for rows</span></span></button>
        </div>
      </Spec>
      <Spec name="Completions" from="app">
        <div className="completions tn-flow">
          <div className="completions__item is-active"><span className="completions__icon"><FileTextIcon aria-hidden /></span><span className="completions__label">tokens.ts</span><span className="completions__detail">packages/ui/src</span><span className="completions__end">⇥</span></div>
          <div className="completions__item"><span className="completions__icon"><FileTextIcon aria-hidden /></span><span className="completions__label">styles.css</span><span className="completions__detail">packages/ui/src</span></div>
        </div>
      </Spec>
    </>
  )
}

// ── Pills, chips, badges, keys, headers ─────────────────────────────────────────────────────────────────────────────

function Chips() {
  return (
    <>
      <Spec name="Pills" from="app" wide>
        <div className="tn-inline tn-labelled">
          <span><button className="home-chip">Working <span className="home-chip__count">3</span></button><small>home-chip</small></span>
          <span><button className="home-row__action">Answer</button><small>home-row action</small></span>
          <span><button className="superego-button dock__pill"><ArrowUpIcon aria-hidden /> Jump to end <kbd>⌘↓</kbd></button><small>dock pill</small></span>
          <span><span className="inspect-pill tn-static">Inspecting <button className="inspect-pill__done">Done <kbd>Esc</kbd></button></span><small>inspect pill</small></span>
          <span><button className="superego-button start-chip"><span className="start-chip__text">workbox</span><CaretDownIcon aria-hidden /></button><small>start-chip</small></span>
        </div>
      </Spec>
      <Spec name="Badges & chips" from="app" wide>
        <div className="tn-inline tn-labelled">
          <span><span className="titlebar__archived">Archived</span><small>titlebar</small></span>
          <span><span className="titlebar__snoozed"><ClockIcon aria-hidden /> 2h</span><small>snoozed</small></span>
          <span><span className="model-picker__badge">Signed in</span><small>model-picker</small></span>
          <span><span className="intent-chip">src/tokens.ts</span><small>intent-chip</small></span>
          <span><span className="attachment"><span className="attachment__icon"><PaperclipIcon aria-hidden /></span><span className="attachment__name">brief.pdf</span><button className="attachment__remove">✕</button></span><small>attachment</small></span>
          <span><span className="attachment attachment--chip composer-item"><span className="attachment__icon"><FileTextIcon aria-hidden /></span><span className="attachment__name">styles.css</span></span><small>composer item</small></span>
          <span><span className="tn-inline"><span className="machine-dot" style={{ color: 'var(--superego-machine-1)' }} /><span className="tab-unsaved" /></span><small>dots</small></span>
        </div>
      </Spec>
      <Spec name="Keys" wide>
        <div className="tn-inline tn-labelled">
          <span><span className="superego-tooltip"><Keycaps keys="⌘⇧E" /></span><small>keycap (ui)</small></span>
          <span><span className="superego-menu__hint">⌘R</span><small>menu hint (ui)</small></span>
          <span className="tn-static-hint"><span className="hotkey-hint is-placed">⌘1</span><small>hotkey hint</small></span>
          <span><span className="ask-option__key">⌃1</span><small>ask key</small></span>
          <span className="dock__footer"><button className="superego-button superego-button--ghost dock__action">Send <kbd>⌘↩</kbd></button><small>dock action</small></span>
          <span><button className="superego-button dock__pill">Jump <kbd>⌘↓</kbd></button><small>dock pill</small></span>
        </div>
      </Spec>
      <Spec name="Headers" wide>
        <div className="tn-headers">
          <Panel title="Panel header" className="tn-panel-head"><span /></Panel>
          <div className="superego-menu__label">Menu label</div>
          <div className="model-picker__heading">Model picker heading</div>
          <div className="home-section__title">Home section title <span className="home-section__count">4</span></div>
          <div className="settings__group-title">Settings group title</div>
          <div className="settings-section"><h2>Settings section</h2></div>
          <h2 className="superego-dialog__title">Dialog title</h2>
          <h2 className="superego-alert__title">Alert title</h2>
        </div>
      </Spec>
    </>
  )
}

// ── Messages & composer ─────────────────────────────────────────────────────────────────────────────────────────────

const K = (role: string, text: string) => <span style={{ color: `var(--superego-syntax-${role})` }}>{text}</span>

function Messages() {
  return (
    <>
      <Spec name="Your message" from="app">
        <div className="tn-thread"><div className="msg msg--user superego-selectable"><div className="md"><p>Make the radii <code>8px</code> everywhere?</p></div></div></div>
      </Spec>
      <Spec name="Markdown" from="app" wide>
        <div className="md superego-selectable">
          <h2>The catalog</h2>
          <p>Rows use <code>--superego-radius</code>; see <a href="#tokens">the tokens</a>, and <a className="thread-ref" href="#ref"><span className="thread-ref__title">Advanced section</span></a>.</p>
          <ul><li>Badges: three paddings</li><li>Keys: six styles</li></ul>
          <blockquote>One radius for rows, one for cards.</blockquote>
          <pre><code>{K('keyword', 'export const')} {K('definition', 'radius')} = {K('string', "'8px'")} {K('comment', '// rows')}{'\n'}{K('keyword', 'function')} {K('function', 'tune')}({K('attribute', 'value')}: {K('type', 'number')}) {'{'} {K('keyword', 'return')} {K('number', '42')} {'}'}{'\n'}<span className="md__line--add">+ added line</span><span className="md__line--del">− removed line</span></code></pre>
        </div>
      </Spec>
      <Spec name="Notice" from="app">
        <div className="notice"><div className="msg__by">Superego</div><div>The daemon restarted; two threads resumed.</div><div className="notice__actions"><Button>Show</Button><Button variant="ghost">Dismiss</Button></div><div className="notice__problem">One couldn't: its machine is offline.</div></div>
      </Spec>
      <Spec name="Turn end" from="app">
        <div className="turn-end"><span>Opus</span><span>4m 12s</span><span>$0.42</span></div>
      </Spec>
      <Spec name="Composer" from="app" wide>
        <div className="tn-dock">
          <div className="dock__box"><div className="composer"><TextArea aria-label="Message" placeholder="Ask for anything…" maxRows={3} /></div></div>
          <div className="dock__footer"><button className="superego-button superego-button--ghost dock__action"><PaperclipIcon aria-hidden /> Attach</button><div className="dock__footer-end"><button className="superego-button superego-button--ghost dock__action">Opus <kbd>⌘M</kbd></button></div></div>
        </div>
      </Spec>
      <Spec name="Pane bar" from="app" wide>
        <div className="tn-frame"><div className="pane-bar"><span>On <code>main</code>, 3 files changed</span><a href="#diff">Open diff</a><span className="pane-bar__note">2m ago</span></div></div>
      </Spec>
    </>
  )
}

// ── Status, machines, marks ─────────────────────────────────────────────────────────────────────────────────────────

const SHAPES: GlyphShape[] = ['idle', 'working', 'done', 'question', 'permission', 'signin', 'error', 'queued', 'stalled', 'landed', 'offline', 'connecting']
const STATUSES: [string, Status, boolean?][] = [
  ['working', { state: 'working' }], ['quiet', { state: 'working' }, true], ['done', { state: 'done', msg: '' }],
  ['question', { state: 'blocked', kind: 'question' }], ['sign in', { state: 'blocked', kind: 'auth' }], ['error', { state: 'error', msg: 'Out of credits' }],
]

function Marks() {
  return (
    <>
      <Spec name="Glyph" wide><div className="tn-inline tn-big">{SHAPES.map((shape) => <Glyph key={shape} shape={shape} label={shape} />)}</div></Spec>
      <Spec name="StatusGlyph & StatusWord" wide>
        <div className="tn-inline">{STATUSES.map(([label, status, quiet]) => <span key={label} className="tn-inline tn-tight"><StatusGlyph status={status} quiet={quiet} /><StatusWord status={status} quiet={quiet} /></span>)}</div>
      </Spec>
      <Spec name="MachineName" wide><div className="tn-inline">{Array.from({ length: 8 }, (_, i) => <MachineName key={i} machine={{ label: `box-${i + 1}`, colour: i + 1 }} />)}</div></Spec>
      <Spec name="Marks & icons">
        <div className="tn-inline">
          {['anthropic', 'openai', 'google', 'mistral', 'xai'].map((p) => <ProviderMark key={p} provider={p} size={16} />)}
          <SuperegoMark /><NamedIcon name="rocket-launch" size={16} fallback="·" /><MagnifyingGlassIcon size={16} aria-hidden /><ArchiveIcon size={16} aria-hidden />
        </div>
      </Spec>
    </>
  )
}

// ── Code, terminal, diffs: tokens the app reads from script ─────────────────────────────────────────────────────────

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

function Code() {
  return (
    <>
      <Spec name="Code colours" wide>
        <pre className="tn-code superego-selectable">
          {['keyword', 'string', 'number', 'comment', 'function', 'type', 'tag', 'attribute', 'definition', 'meta', 'inserted', 'deleted', 'invalid'].map((role) => <span key={role} style={{ color: `var(--superego-syntax-${role})` }}>{role} </span>)}
        </pre>
      </Spec>
      <Spec name="Terminal" wide>
        <pre className="tn-terminal superego-selectable" style={{ color: 'var(--superego-terminal-fg)', background: 'var(--superego-terminal-bg)' }}>
          {ANSI.map((c) => <span key={c} style={{ color: `var(--superego-terminal-${c})` }}>{c} </span>)}{'\n'}
          {ANSI.map((c) => <span key={c} style={{ color: `var(--superego-terminal-bright-${c})` }}>{c} </span>)}{'\n'}
          <span style={{ background: 'var(--superego-terminal-selection)' }}>selected text</span> $ <span style={{ background: 'var(--superego-terminal-cursor)' }}> </span>
        </pre>
      </Spec>
      <Spec name="Diff lines" wide>
        <div className="tn-diff superego-selectable">
          <div style={{ background: 'var(--superego-diff-added-bg)', color: 'var(--superego-diff-added-text)' }}>+ pane: added line</div>
          <div style={{ background: 'var(--superego-diff-removed-bg)', color: 'var(--superego-diff-removed-text)' }}>− pane: removed line</div>
          <div style={{ background: 'var(--superego-diff-edit-added-bg)' }}>+ edit in a thread</div>
          <div style={{ background: 'var(--superego-diff-edit-removed-bg)' }}>− edit in a thread</div>
          <div><span style={{ color: 'var(--superego-diff-added)' }}>+12</span> <span style={{ color: 'var(--superego-diff-removed)' }}>−3</span> <span style={{ color: 'var(--superego-status-success)' }}>Merged</span> <span style={{ color: 'var(--superego-status-blocked-text)' }}>Waiting</span></div>
        </div>
      </Spec>
    </>
  )
}

// ── The scales themselves ───────────────────────────────────────────────────────────────────────────────────────────

function Scales() {
  return (
    <>
      <Spec name="Type scale" wide>
        <div className="tn-type">
          {['xs', 'sm', 'ui', 'body', 'mono', 'title'].map((size) => (
            <div key={size} style={{ fontSize: `var(--superego-text-${size})`, fontFamily: size === 'mono' ? 'var(--superego-mono)' : undefined, lineHeight: size === 'body' ? 'var(--superego-leading-body)' : 'var(--superego-leading-ui)' }}>
              <code>{size}</code> The fox renames the canvas
            </div>
          ))}
        </div>
      </Spec>
      <Spec name="Spacing">
        <div className="tn-space">{[1, 2, 3, 4, 5, 6, 7].map((n) => <div key={n}><code>{n}</code><span style={{ width: `var(--superego-space-${n})` }} /></div>)}</div>
      </Spec>
      <Spec name="Radii & surfaces">
        <div className="tn-inline">
          {[['radius', '--superego-radius', '--superego-surface'], ['radius-lg', '--superego-radius-lg', '--superego-raised'], ['window', '--superego-window-radius', '--superego-chrome']].map(([label, radius, bg]) => (
            <div key={label} className="tn-radius" style={{ borderRadius: `var(${radius})`, background: `var(${bg})`, boxShadow: 'var(--superego-card-edge)' }}><code>{label}</code></div>
          ))}
        </div>
      </Spec>
      <Spec name="Grounds">
        <div className="tn-grounds">
          {['ground', 'chrome', 'sidebar-bg', 'bg', 'pane-tab', 'surface', 'raised', 'bubble'].map((g) => <div key={g} style={{ background: `var(--superego-${g})` }}><code>{g}</code></div>)}
        </div>
      </Spec>
    </>
  )
}

export const SECTIONS: { id: string; title: string; draw: () => ReactNode }[] = [
  { id: 'buttons', title: 'Buttons', draw: () => <Buttons /> },
  { id: 'fields', title: 'Fields', draw: () => <Fields /> },
  { id: 'controls', title: 'Controls', draw: () => <Controls /> },
  { id: 'overlays', title: 'Menus & overlays', draw: () => <Overlays /> },
  { id: 'dialogs', title: 'Dialogs', draw: () => <Dialogs /> },
  { id: 'rows', title: 'Lists & rows', draw: () => <Rows /> },
  { id: 'chips', title: 'Pills, badges, keys & headers', draw: () => <Chips /> },
  { id: 'messages', title: 'Messages & composer', draw: () => <Messages /> },
  { id: 'marks', title: 'Status & machines', draw: () => <Marks /> },
  { id: 'code', title: 'Code, terminal & diffs', draw: () => <Code /> },
  { id: 'scales', title: 'Scales & grounds', draw: () => <Scales /> },
]
