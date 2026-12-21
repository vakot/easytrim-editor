# Workspace History foundation

`apps/desktop/src/domain/workspace-history.ts` is the public, framework-independent API. The app
store integration lives in `apps/desktop/src/app/store/integration/workspace-history.ts`. The
timeline is runtime-only Redux state and is excluded from persistence. There is no Activity Feed,
diagnostic, History UI, storage, or native dependency.

## Editor operations

The editor's existing reducers remain the source of truth. One app listener observes committed
edit actions for trim, crop, rotation, flips, audio track settings, and chapters. It compares
canonical editor projections before and after each action, so analysis results, waveform URLs,
playback, preview, and other runtime state never enter history. Audio entries are scoped to a
stream and chapter entries to a chapter ID, keeping unrelated tracks and chapters out of a change.

Trim drag and chapter-range drag share `useTimelineRangeEditing`; trim and crop drag start and end
explicit operation groups at their existing pointer boundaries. Standalone keyboard trim steps and
rotation commands with the same label coalesce when consecutive dispatches are within 500 ms.
Audio volume already dispatches once on slider release, so it produces one operation at commit.

`undoWorkspaceHistory`, `redoWorkspaceHistory`, and `applyHistoryPosition` preflight all state
changes against the current target snapshots. They replay through the original trim, crop,
transform, audio, and chapter actions. This retains trim-dependent audio analysis invalidation,
filter waveform invalidation, transform resolution updates, and instance snapshot synchronization.
Inactive instances receive snapshot updates directly, while their runtime caches remain unloaded.
A mismatch rejects the requested transition without moving the cursor. Editor state changes replay
synchronously. Source and instance lifecycle transitions use the asynchronous external-operation
adapter described below.

## Source and Editing Instance lifecycle

The application records one semantic operation after each successful import, duplicate, close,
source-file delete, and source-file restore. Lifecycle records retain the affected Editing Instance
IDs, ordering, source reference, and editor snapshot needed to reopen the same drafts. They omit
media descriptors and export attempts; replay merges current runtime media and export state into
instances that still exist. Multiple instances for one physical source remain distinct.

Source switching creates a workspace-targeted `navigation` operation only after activation
succeeds. Ordinary Undo/Redo skips navigation without switching the active source. Direct position
navigation replays it. Importing, duplicating, closing, and reopening instances are meaningful
external operations. Native file replay calls the existing trash/restore adapters and updates
availability only after native success. Delete replay is rejected while a queued or running export
or source reservation uses the file; instance removal is similarly rejected while its exports or
reservations are active. Native failures leave availability and the history cursor unchanged.
Automatic delete-after-export uses the same source-file history contract.

## Ownership and capture

Create one `WorkspaceHistory` coordinator for the workspace, never one per Editing Instance.
The coordinator owns the committed timeline and cursor; existing editor state remains authoritative.
The existing editor state remains canonical. The app store owns one workspace history timeline;
the editor does not own per-instance history logs.

Operation metadata is caller-supplied: use a stable unique ID, a descriptive label, and a finite
Unix timestamp in milliseconds. Instance targets carry both an instance ID and source ID.
Two instances referencing the same file remain separate targets; file paths are not identities.

Use `identifyHistoryChanges(target, before, after)` on an explicit projection of durable fields.
Field names are opaque keys, not executable property paths. Project nested settings as individual
fields when fine-grained tracking is needed; arrays and object-valued fields are atomic values.
Missing fields use `{ present: false }`, distinct from a present `null`. Undefined, non-finite
numbers, functions, cycles, class instances, buffers, and other non-JSON resources are rejected.
Structural equality ignores object key order. Values are copied on entry and exit.

`record` describes an operation already committed by business logic; it does not execute edits.
`begin` / `capture` / `end` defines an explicit continuous-interaction boundary. Capture consecutive
projected changes, possibly across several targets. Repeated fields retain their first before and
last after values, and net no-ops disappear. Discontinuous repeated changes are rejected.
Finish the boundary even when the interaction returns to its original value; `end` then returns false.
Open groups block navigation and independent recording. There is no timer-based grouping.

## Replay contract

Position zero is the baseline; position N means the first N operations have been applied.
`undo`, `redo`, and `goTo` submit a `HistoryTransition` to the supplied adapter. Steps are ordered
in replay order, descending for undo and ascending for redo. For a state operation, undo expects
`after` and writes `before`; redo expects `before` and writes `after`. Apply all fields in an
operation atomically. Never resolve identities by physical path or the currently active source.

The adapter must validate the entire plan and apply it transactionally. Return true only after
all steps succeed. On false or rejection/throw, leave business state unchanged (or compensate any
partial external effects before settling). The engine cannot roll back filesystem effects.
External operations identify an adapter handler with `type` and serializable `payload`; the handler
must support both directions, preflight availability/permissions, and provide rollback or an
atomic native transaction. Unknown handlers or unavailable sources must reject the transition.
Do not record irreversible side effects as external reversible operations.

While awaiting the adapter, the cursor remains at its original position. Recording/capture from
replay is suppressed; concurrent navigation and operation boundaries are rejected. Success alone
advances the cursor. Errors propagate to the caller, and the lock is released on every outcome.
The adapter must prevent conflicting application edits during replay; this engine is not a store
middleware and cannot intercept unrelated application mutations.

State operations have `edit` or `navigation` roles. Source switching can be represented with a
workspace target and navigation role. Ordinary Undo/Redo seeks the next meaningful edit/external
operation and ignores intervening navigation steps without requiring extra key presses. Direct
history-position navigation applies navigation operations.
Informational operations never invoke a replay handler and cannot reverse external effects.
Direct navigation can select every position, including positions containing only information.
Recording a nonempty operation at a past position replaces the future branch; no-op recording
preserves it. Ordinary Undo/Redo at an endpoint returns false.

## Workspace Recovery

Workspace Recovery stores the isolated version-1 history document alongside the existing Editing
Instance snapshots and active identity. It includes committed entries, the current position, and the
redo branch; open interaction groups and in-flight replay locks remain runtime-only. Recovery
validates history independently from the workspace document, so missing, malformed, or unsupported
history is ignored while otherwise valid instances and snapshots remain recoverable. Older recovery
documents without a history field continue to load with an empty timeline.

History is written through the existing recovery save boundary. The restore notice is promoted on
every start (abnormal or graceful) and persists across restarts until the user explicitly dismisses
it or opens new files (which auto-consumes the candidate). Dismissal is keyed by the candidate
backup ID and persisted in localStorage, so a new candidate with a different ID will show the
notice again. A graceful shutdown retains the candidate (does not clear it) so the notice remains
available on the next start. Restore source availability and stable Editing Instance identities
before hydrating the committed history. Replay continues through the normal editor and asynchronous
lifecycle adapters, so unavailable sources or failed external operations reject transitions without
advancing the restored cursor.
