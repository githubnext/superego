/// <reference path="./env.d.ts" />
// What `import … from 'superego/ui'` gives an author: the stable surface of the UI half. A profile's UI modules get
// these at run time (profile-ui.ts), and an author's types are this file's, flattened (packages/sdk/types.ts). What's here
// follows the extension API's semver (`EXTENSION_API`). The window's own workings (its registry, the shell's state,
// the host's helpers) are `superego/unstable` (sdk-unstable.ts): there for the bundled extensions, and changed
// whenever the window changes. Bundled extensions import `@superegotools/app/ui`, which has both.

// In the order an author meets them (the order of the flattened 'superego/ui' they read).

// Defining a UI half, and what its setup is given.
export { defineUiExtension, type UiExtension, type UiApi } from './extension-api.ts'
export { defineWindowAction as defineAction, type WindowAction, type WindowContext } from './actions.tsx'
export type { Dispatch } from './actions.tsx'
export type {
  AnsweredFrom, Ask, AskAction, AskOption, AskTone, View, ViewContext, ViewProps, PaneKind, PaneProps, PaneSuggestion, SlotProps, BehaviourSlot, EditorSlotProps, Destination, SidebarFilter, ToolCallProps, ToolGroup, ToolGroupProps, ToolNote, ToolRow,
  ToolRowCall, ToolState, EntryProps, CodeBlockProps, LinkHandler, LinkProps, LinkWhere, LinkAttributes, NewThreadField, NewThreadFieldProps, SettingsComponentProps,
  WindowEvent, WindowEvents, WindowState, WorkRun, WorkPart, WorkBlock, WorkStatus,
} from './extension-api.ts'
export type { Place, Placement } from '../shared/layout.ts'
export type { Store } from './local-state.ts'
export { useLocalState } from './local-state.ts'
export { TextEditor, TEXT_MODES, type TextEditorProps, type TextMode } from './text-editor.tsx'
export type { Completion, CompletionAsk, CompletionProvider, CompletionWord, ComposerCommand, ComposerWhere, MentionItem, MentionSource, SentBlock, SentWhere, SentWith } from './composer.ts'
export type { ImageItem } from './images.tsx'
export type { Theme, SyntaxRole, TerminalRole, Appearance, Color } from '@superegotools/ui/themes'

// Reaching machines and the window: calls, live values, threads, the selection, features and versions.
export { useValue, useMethod, preloadMethod, call, has, version, useAppSetting, type MethodState } from './client.ts'
export { useMachines, useThreads, useAllThreads, useAllProjects, useSelection, useProjects, useShell, type NewProjectStart, type NewThreadStart, type ProjectAt, type Selection, type ThreadDraft } from './state.tsx'
export type { Project } from './projects.ts'
export { ProjectIcon, type ProjectIconOf, type ProjectIconProps } from './project-icon.tsx'
export { useDispatch } from './Shell.tsx'
export { useApp } from './registry.tsx'
export { usePlacement } from './placement.tsx'
export { useNarrow } from './media.ts'
export { useShortcut, keyLabel, choiceKeys } from './keys.ts'
export { useComposer, useComposerClaim, type Composer, type ComposerClaim } from './composer-view.tsx'
export { addToComposer, insertInComposer, type ComposerItem } from './composer-items.ts'
export { currentDecision, decisionName, decisionWords, standingFor, EXTENSION_API, mentionHref, mentionRef, statusLabel, statusShape, statusWord, STATUS_WORDS } from '@superegotools/protocol'
export type { Block, Decision, DecisionThread, Json, MessageOrigin, Note, Project as ProjectInfo, NoticeAction, Status, StatusShape, StatusState, ThreadInfo } from '@superegotools/protocol'
export type { MachineEntry } from '../shared/bridge.ts'

// Components to build from; `h` for a module that isn't JSX.
export { createElement as h, Fragment } from 'react'
export { Markdown } from './Markdown.tsx'
export { Question, type QuestionProps } from './waiting.tsx'
export { MachineJob } from './job-row.tsx'
export { useThreadAsks, type ThreadAsk } from './asks.tsx'
export { ThreadRef } from './thread-ref.tsx'
export { Lightbox } from './lightbox.tsx'
export { TerminalOutput, type TerminalOutputProps } from './terminal-output.tsx'
export { useImageSource, type LoadedImage } from './images.tsx'
export { transcriptLinks, type TranscriptLink } from './links.tsx'
export { parseWikilink, WIKILINK, wikilinkHref, type Wikilink } from './wikilinks.ts'
export { Picker, type PickerProps, type PickerRow } from './picker.tsx'
export { PaneHeader, PaneNote, PaneButton, PaneAction, PaneItem, PaneTabs, PaneToolbar, PANE_PRIORITY, type PaneItemProps } from './pane-header.tsx'
export { PaneMessage, usePaneMention, useTabGlyph, useTabNote, type PaneMention } from './panes.tsx'
export { PaneMoved, paneShown, refuse, usePaneActs, type PaneActHandler, type PaneActHandlers, type PaneActHow } from './pane-acts.tsx'
export { usePaneResume, type PaneResumeOwner, type ResumeOutcome } from './pane-resume.tsx'
export { WebView, hasWebViews, OVERLAYS, type WebViewHandle, type WebViewProps } from './web-view.tsx'
export { useMinimizedPanes } from './minimized-panes.ts'
export { expandPane, minimizePane } from './pane-focus.ts'
export { useKeptPage, type KeptPage } from './kept-web-views.ts'
export type { Driving, OpenAnswer, OpenAsk, PageDialog, PageDialogAnswer, PermissionAsk, SitePermission, WebViewEvent, WebViewState, WebViewPartition } from '../shared/bridge.ts'
export { HeaderChip, ThreadBadge, Chip, factsOf } from './marks.tsx'
export { HomeSection, HomeRow, useHomeAsk, type HomeAsk } from './Home.tsx'
export { ThreadMenuItem } from './thread-menu.tsx'
export { DiffSizeStat, DiffStat } from './diff.tsx'
export { describeSize, diffKind, diffSize, secondary, type DiffCount, type DiffKind, type DiffSize } from './diffs/files.ts'
export { Diff, parseDiff, type DiffFile } from './diffs/view.tsx'
export { FileEditor, type FileEditorProps } from './file-editor.tsx'
export { SignInFlow, type SignInFlowProps } from './sign-in-flow.tsx'
export { SetupRow, type SetupFound } from './Setup.tsx'
export {
  Button, Callout, type CalloutProps, ConfirmDialog, ContextMenu, Dialog, Glyph, IconButton, List, ListItem, Menu, Panel, Popover, PromptDialog, Select, StatusGlyph, StatusWord,
  Switch, TextArea, TextField, Tooltip, type ConfirmDialogProps, type DialogProps, type GlyphShape, type PromptDialogProps, type SelectOption,
} from '@superegotools/ui'
export * from '@superegotools/ui/icons'
