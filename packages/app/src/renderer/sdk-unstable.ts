/// <reference path="./env.d.ts" />
// What `import … from 'superego/unstable'` gives: the window's own workings, which the bundled extensions build on and
// which change whenever the window does, with no notice in the extension API's version. Reach for one only when the
// stable surface (`superego/ui`, sdk-ui.ts) has nothing for it, and say so where it's used. It holds what the bundled
// extensions and blocks use, and no more: a test harness's parts are internals.ts.
export { useRegistry, type Registry } from './registry.tsx'
export { fileKind, paneKind, paneTitle, shownPanes, urlKind } from './lookups.ts'
export { Slot } from './placement.tsx'
export { useFileManager, type FileManager } from './file-manager.tsx'
export { MONO_FONT } from '../shared/app-settings.ts'
export { SendButton } from './composer-box.tsx'
export { useNarrowing, type Narrowing as SidebarNarrowing } from './state.tsx'
export { isPinned, SHOW_PINNED, type Pin } from './pins.ts'
export { useLocalState } from './local-state.ts'
export { score } from './score.ts'
export { ago } from './sidebar/model.ts'
export { archivedWhen, listArchived, listRecentArchived, search, threadPath, type ArchivedThreads, type Searchable } from './thread-search.ts'
export { channel, preloadThread, useHoverPreload, useThreadView } from './client.ts'
export type { BridgeChannel } from '../shared/bridge.ts'
export { askText, siteName, thisComputer } from '../shared/site-permissions.ts'
export { describeImage, ImageFrame, loadWebImages, TALL } from './images.tsx'
export { MachineDrift } from './machine-drift.tsx'
export { SpelledBadges } from './marks.tsx'
export { Output } from './tool-rows.tsx'
export { copyText } from './copy-text.ts'
export { saveFile } from './save-file.ts'
export { useAppDark } from './appearance.ts'
// Changed files and their diffs, fetched as they're scrolled to and drawn by @pierre/diffs (loaded only when shown).
export { coreFirst, DiffFiles, folded, foldedApart, LARGE_DIFF, splitDiff, type DiffChange, type DiffEntry, type DiffPatch, type FileChange, type FileState, type FoldReason, type PatchFetcher } from './diffs/files.ts'
export { DiffFilesView, DiffWrapToggle, type DiffAnnotation, type DiffFilesViewProps, type DiffNote } from './diffs/view.tsx'
// Changes by intent (the `diff.intents` setting): a diff's hunks grouped by the thread's model, drawn as cards or an outline.
export { hunkFiles, IntentCards, IntentDiff, IntentOutline, IntentToggle, INTENTS_SETTING, useIntents, useIntentsMode, type DiffView, type HunkFile, type IntentsMode } from './intents.tsx'
export { ToolSteps } from './transcript.tsx'
// What's unread: one rule for the bell, notifications and the counts (see @superegotools/protocol's status.ts).
export { unread } from '@superegotools/protocol'
export { HomeBriefing, useStartThread } from './Home.tsx'
export { FolderField, recentFolders } from './folder-field.tsx'
// The model menu and a list of models in the user's order, as Settings → Models & Providers has them (Canvas's image models too).
export { ModelPicker, modelGroups } from './model-picker.tsx'
export { ModelList, type ListedModel } from './settings/model-list.tsx'
export { useProjectPage } from './project-page.tsx'

// What Project pages draws a project's page with (its page, On deck, the sidebar's group, extensions/project-pages): the
// sidebar's model of the projects and its ways (opening a project's conversation, its machines' chips, a failure said
// there), the pane menu's kinds, pinned panes (the core's: `ProjectRecord.pins`), and a card's answers as a thread has them.
export { Chip as SeatChip, useLit, useOpenConversation, useSidebarModel } from './sidebar/Sidebar.tsx'
export { isLane, keyOf, type At as SidebarAt, type ProjectRow, type Seat as SidebarSeat } from './sidebar/model.ts'
export { sayFailure } from './sidebar/state.ts'
export { paneMenu, useLayout } from './placement.tsx'
export { profileScope } from './registry.tsx'
export { shortPath } from './short-path.ts'
export { newestRecord, openPin, pinIcon, pinTarget, pinTitle } from './project-pins.ts'
export { Options as CardOptions } from './waiting.tsx'
export { runViewAction } from './data-views.tsx'
