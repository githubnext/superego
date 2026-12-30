// What `import … from 'superego'` gives a profile's daemon modules: the stable author surface of the daemon half. The
// daemon hands profiles exactly these values at run time (profiles.ts, `provideSdk`), and an author's types are this
// file's, flattened (packages/sdk/types.ts). What's here follows the extension API's semver (`EXTENSION_API`); what
// isn't (pi-durable's entry records) is unstable, and says so.
//
// In the order an author meets them (the order of the flattened 'superego' they read): an extension's daemon half and
// what its setup is given, a profile, the agent's tools and schemas, then the shapes these use.
export { defineDaemonExtension, defineAction } from './extension.ts'
export type {
  DaemonExtension, DaemonApi, AgentChoice, AgentPart, AgentPartsAnswer, AgentPartsThread, ExtensionEntry, LiveValue, ScopedValue, ParkedCall, ParkedCalls, ThreadState, ThreadHooks, ThreadStarting,
  ThreadDraft, OutgoingMessage, MessageBlock, SendTransform, MentionResolve, MentionTarget, ThreadNotice, WakeBudget, Woken, StatusContribution, ArchiveNote, ArchiveNotes, AuthFlow, AuthFlowEvent, RunRecord, ToolCallRecord, ThreadActivity, SettingsSection, ExtensionProvider, ProviderSignIn, MachineDraft, MachinePatch,
  GitFetched, GitMirror, GitPlaces,
  Brought, JobChoice, JobHandle, JobQuestion, MachineArchive, MachineClaim, MachineKind, MachineOwner, MachineQuestion, MachineStands, OwnerCall, PlaceDescription, PlaceOffer, PlaceOutline, PlaceQuery, PlaceSpec, PlaceStart, Slept, Stopped, ThreadCopy, ThreadEnded,
  Completion, CompletionModelRequest, CompletionRequest, CompletionTier,
} from './extension.ts'
export type { DaemonContext } from './host.ts'
export type { BadJsonFile, JsonFile, JsonFileOptions } from './json-file.ts'
export type { FittedImage, ImageFit } from './extension.ts'
export type { LoginEnv } from './login-env.ts'
export { canPark } from './parked.ts'
export { defineProfile } from './profiles.ts'
export { describeReport, reportExcerpt } from './reports.ts'
export type { ReportHow } from './reports.ts'
export type { LoadedSpec, ProfileSpec, ProfileRef, ProfileKey } from './profiles.ts'
export { defineExtension, defineSignal, defineTool, GenerationTask, hook, section, wrapSection, wrapTool } from '@earendil-works/pi-durable'
export type { Extension as AgentExtension } from '@earendil-works/pi-durable'
export { WAKES_PER_HOUR, arr, blockErrors, bool, currentDecision, decisionName, decisionWords, int, lit, mentionHref, mentionRef, nullable, num, obj, opt, questionLine, RpcError, standingFor, str, union, unknown } from '@superegotools/protocol'
export { loginShell } from './login-shell.ts'
export { adoptGroup, processTable, spawnGroup } from './process-group.ts'
export type { AdoptedExit, AdoptedGroup, GroupExit, ProcessEntry, ProcessTable, SpawnedGroup, SpawnGroupOptions } from './process-group.ts'
export type {
  Teardown, TeardownReason, ModelCatalog, ActionDef, ActionInfo, PageCapture, PageCaptureRequest, Project, ProjectSettingInfo, ProjectSettingSpec, AuthEvent, AuthPrompt, DataIcon, DataPlace, DataView, ExtensionAbout, Exposure, PaneKindAbout, PaneSelection, PaneView, Json, JsonSchema, MachineEntry, MessageOrigin, Note, NoticeAction, Static, ThreadAt, ThreadInfo,
  Block, BlocksUse, Button, ListItem, Value,
  Decision, DecisionThread,
} from '@superegotools/protocol'
