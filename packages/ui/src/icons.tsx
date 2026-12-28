/// <reference path="./phosphor.d.ts" />
// Icons: Phosphor (phosphoricons.com), regular weight unless asked, in the text's colour. The ones the app and its
// extensions use, by Phosphor's own names (ArchiveIcon); add one here, and to phosphor.d.ts, to use it. A few Phosphor
// lacks are drawn on its grid below.
import { forwardRef } from 'react'
import type { Icon as PhosphorIcon, IconWeight as Weight } from '@phosphor-icons/react'
import IconBase from '@phosphor-icons/react/dist/lib/IconBase'

export { ArchiveIcon } from '@phosphor-icons/react/dist/csr/Archive'
export { AtIcon } from '@phosphor-icons/react/dist/csr/At'
export { GitMergeIcon } from '@phosphor-icons/react/dist/csr/GitMerge'
export { ArrowsLeftRightIcon } from '@phosphor-icons/react/dist/csr/ArrowsLeftRight'
export { ArrowUpIcon } from '@phosphor-icons/react/dist/csr/ArrowUp'
export { CardsIcon } from '@phosphor-icons/react/dist/csr/Cards'
export { ChatsIcon } from '@phosphor-icons/react/dist/csr/Chats'
export { ColumnsIcon } from '@phosphor-icons/react/dist/csr/Columns'
export { ColumnsPlusRightIcon } from '@phosphor-icons/react/dist/csr/ColumnsPlusRight'
export { ArrowsOutLineHorizontalIcon } from '@phosphor-icons/react/dist/csr/ArrowsOutLineHorizontal'
export { ArrowsInSimpleIcon } from '@phosphor-icons/react/dist/csr/ArrowsInSimple'
export { ArrowsOutSimpleIcon } from '@phosphor-icons/react/dist/csr/ArrowsOutSimple'
export { DeviceMobileIcon } from '@phosphor-icons/react/dist/csr/DeviceMobile'
export { DeviceTabletIcon } from '@phosphor-icons/react/dist/csr/DeviceTablet'
export { LaptopIcon } from '@phosphor-icons/react/dist/csr/Laptop'
export { ResizeIcon } from '@phosphor-icons/react/dist/csr/Resize'
export { GlobeIcon } from '@phosphor-icons/react/dist/csr/Globe'
export { IdentificationBadgeIcon } from '@phosphor-icons/react/dist/csr/IdentificationBadge'
export { KeyIcon } from '@phosphor-icons/react/dist/csr/Key'
export { ShieldCheckIcon } from '@phosphor-icons/react/dist/csr/ShieldCheck'
export { ShieldWarningIcon } from '@phosphor-icons/react/dist/csr/ShieldWarning'
export { WarningIcon } from '@phosphor-icons/react/dist/csr/Warning'
export { ChatTextIcon } from '@phosphor-icons/react/dist/csr/ChatText'
export { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise'
export { ArrowCircleUpIcon } from '@phosphor-icons/react/dist/csr/ArrowCircleUp'
export { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise'
export { ArrowDownIcon } from '@phosphor-icons/react/dist/csr/ArrowDown'
export { ArrowElbowDownRightIcon } from '@phosphor-icons/react/dist/csr/ArrowElbowDownRight'
export { ArrowElbowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowElbowRight'
export { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft'
export { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight'
export { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut'
export { BellIcon } from '@phosphor-icons/react/dist/csr/Bell'
export { PaletteIcon } from '@phosphor-icons/react/dist/csr/Palette'
export { LayoutIcon } from '@phosphor-icons/react/dist/csr/Layout'
export { TerminalWindowIcon } from '@phosphor-icons/react/dist/csr/TerminalWindow'
export { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece'
export { HardDrivesIcon } from '@phosphor-icons/react/dist/csr/HardDrives'
export { BroomIcon } from '@phosphor-icons/react/dist/csr/Broom'
export { PlugsConnectedIcon } from '@phosphor-icons/react/dist/csr/PlugsConnected'
export { PlugIcon } from '@phosphor-icons/react/dist/csr/Plug'
export { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown'
export { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft'
export { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight'
export { ChatCircleIcon } from '@phosphor-icons/react/dist/csr/ChatCircle'
export { NotebookIcon } from '@phosphor-icons/react/dist/csr/Notebook'
export { ShapesIcon } from '@phosphor-icons/react/dist/csr/Shapes'
export { ScribbleIcon } from '@phosphor-icons/react/dist/csr/Scribble'
export { CircleIcon } from '@phosphor-icons/react/dist/csr/Circle'
export { ChatsCircleIcon } from '@phosphor-icons/react/dist/csr/ChatsCircle'
export { CheckIcon } from '@phosphor-icons/react/dist/csr/Check'
export { CornersInIcon } from '@phosphor-icons/react/dist/csr/CornersIn'
export { CornersOutIcon } from '@phosphor-icons/react/dist/csr/CornersOut'
export { CommandIcon } from '@phosphor-icons/react/dist/csr/Command'
export { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy'
export { CurrencyDollarIcon } from '@phosphor-icons/react/dist/csr/CurrencyDollar'
export { CodeIcon } from '@phosphor-icons/react/dist/csr/Code'
export { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure'
export { CursorClickIcon } from '@phosphor-icons/react/dist/csr/CursorClick'
export { HandIcon } from '@phosphor-icons/react/dist/csr/Hand'
export { CameraIcon } from '@phosphor-icons/react/dist/csr/Camera'
export { KeyboardIcon } from '@phosphor-icons/react/dist/csr/Keyboard'
export { ListBulletsIcon } from '@phosphor-icons/react/dist/csr/ListBullets'
export { DotsThreeIcon } from '@phosphor-icons/react/dist/csr/DotsThree'
export { FileIcon } from '@phosphor-icons/react/dist/csr/File'
export { ImageBrokenIcon } from '@phosphor-icons/react/dist/csr/ImageBroken'
export { FilePlusIcon } from '@phosphor-icons/react/dist/csr/FilePlus'
export { GitDiffIcon } from '@phosphor-icons/react/dist/csr/GitDiff'
export { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText'
export { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen'
export { FolderSimpleIcon } from '@phosphor-icons/react/dist/csr/FolderSimple'
export { FolderSimplePlusIcon } from '@phosphor-icons/react/dist/csr/FolderSimplePlus'
export { GearSixIcon } from '@phosphor-icons/react/dist/csr/GearSix'
export { SidebarSimpleIcon } from '@phosphor-icons/react/dist/csr/SidebarSimple'
export { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch'
export { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest'
export { LifebuoyIcon } from '@phosphor-icons/react/dist/csr/Lifebuoy'
export { LinkBreakIcon } from '@phosphor-icons/react/dist/csr/LinkBreak'
export { ListIcon } from '@phosphor-icons/react/dist/csr/List'
export { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass'
export { MagnifyingGlassMinusIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlassMinus'
export { MagnifyingGlassPlusIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlassPlus'
export { MinusIcon } from '@phosphor-icons/react/dist/csr/Minus'
export { NotePencilIcon } from '@phosphor-icons/react/dist/csr/NotePencil'
export { PaperclipIcon } from '@phosphor-icons/react/dist/csr/Paperclip'
export { PauseIcon } from '@phosphor-icons/react/dist/csr/Pause'
export { PlayIcon } from '@phosphor-icons/react/dist/csr/Play'
export { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple'
export { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus'
export { StarIcon } from '@phosphor-icons/react/dist/csr/Star'
export { DotsSixVerticalIcon } from '@phosphor-icons/react/dist/csr/DotsSixVertical'
export { PushPinIcon } from '@phosphor-icons/react/dist/csr/PushPin'
export { PushPinSlashIcon } from '@phosphor-icons/react/dist/csr/PushPinSlash'
export { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle'
export { SquareSplitHorizontalIcon } from '@phosphor-icons/react/dist/csr/SquareSplitHorizontal'
export { TableIcon } from '@phosphor-icons/react/dist/csr/Table'
export { StopIcon } from '@phosphor-icons/react/dist/csr/Stop'
export { TerminalIcon } from '@phosphor-icons/react/dist/csr/Terminal'
export { ArrowsDownUpIcon } from '@phosphor-icons/react/dist/csr/ArrowsDownUp'
export { ClockIcon } from '@phosphor-icons/react/dist/csr/Clock'
export { CloudIcon } from '@phosphor-icons/react/dist/csr/Cloud'
export { MoonIcon } from '@phosphor-icons/react/dist/csr/Moon'
export { CursorIcon } from '@phosphor-icons/react/dist/csr/Cursor'
export { ListChecksIcon } from '@phosphor-icons/react/dist/csr/ListChecks'
export { PulseIcon } from '@phosphor-icons/react/dist/csr/Pulse'
export { UploadSimpleIcon } from '@phosphor-icons/react/dist/csr/UploadSimple'
export { WrenchIcon } from '@phosphor-icons/react/dist/csr/Wrench'
export { XIcon } from '@phosphor-icons/react/dist/csr/X'
export { XCircleIcon } from '@phosphor-icons/react/dist/csr/XCircle'
export type { Icon, IconProps, IconWeight } from '@phosphor-icons/react'

/**
 * Open a pane beside: a window split in two, a plus in the new half. Phosphor's ColumnsPlusRight is the layout switch's,
 * so this one is drawn on its grid, from SquareSplitHorizontal's lines; one weight, regular, whatever is asked.
 */
const panePlus = (
  <>
    <path d="M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,56h72V200H40ZM216,200H128V56h88Z" />
    <path d="M164,104v16H148a8,8,0,0,0,0,16h16v16a8,8,0,0,0,16,0V136h16a8,8,0,0,0,0-16H180V104a8,8,0,0,0-16,0Z" />
  </>
)
const panePlusWeights = new Map<Weight, typeof panePlus>((['thin', 'light', 'regular', 'bold', 'fill', 'duotone'] as const).map((w) => [w, panePlus]))
export const PanePlusIcon: PhosphorIcon = forwardRef((props, ref) => <IconBase ref={ref} {...props} weights={panePlusWeights} />)
PanePlusIcon.displayName = 'PanePlusIcon'

/**
 * Wrap lines: a long line that turns back under itself, between two short ones. Phosphor has none, so it's drawn on its
 * grid with its regular stroke; one weight, whatever is asked.
 */
const wrapLines = (
  <g fill="none" stroke="currentColor" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round">
    <path d="M40,64H216" />
    <path d="M40,128H188a32,32,0,0,1,0,64H136" />
    <path d="M160,168l-24,24,24,24" />
    <path d="M40,192H96" />
  </g>
)
const wrapLinesWeights = new Map<Weight, typeof wrapLines>((['thin', 'light', 'regular', 'bold', 'fill', 'duotone'] as const).map((w) => [w, wrapLines]))
export const WrapLinesIcon: PhosphorIcon = forwardRef((props, ref) => <IconBase ref={ref} {...props} weights={wrapLinesWeights} />)
WrapLinesIcon.displayName = 'WrapLinesIcon'
