import { parseAudioTrackProcessing } from "@/domain/audio-processing";
import {
  migrateAudioTrackProcessing,
  migrateAudioTrackSelection,
} from "@/domain/legacy-audio-processing";
import { WorkspaceHistory } from "@/domain/workspace-history";

import type { WorkspaceRecoveryBackup } from "./workspace-recovery.types";

const CURRENT_KEY = "easytrim:workspace-recovery:current";
const CANDIDATE_KEY = "easytrim:workspace-recovery:candidate";
const DISMISSED_KEY = "easytrim:workspace-recovery:dismissed";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isSnapshot(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.source) || !isRecord(value.audio)) return false;
  if (
    typeof value.source.sourcePath !== "string" ||
    typeof value.source.displayName !== "string" ||
    !Array.isArray(value.audio.tracks) ||
    !(
      value.crop === null ||
      (isRecord(value.crop) &&
        isFiniteNumber(value.crop.x) &&
        isFiniteNumber(value.crop.y) &&
        isFiniteNumber(value.crop.width) &&
        isFiniteNumber(value.crop.height))
    ) ||
    typeof value.flipHorizontal !== "boolean" ||
    typeof value.flipVertical !== "boolean" ||
    !isFiniteNumber(value.rotation)
  )
    return false;
  const trim = value.trim;
  return (
    isRecord(trim) &&
    (trim.kind === "full-source" ||
      (isFiniteNumber(trim.startMicros) &&
        isFiniteNumber(trim.endMicros) &&
        trim.startMicros >= 0 &&
        trim.endMicros >= trim.startMicros)) &&
    value.audio.tracks.every(
      (track) =>
        isRecord(track) &&
        typeof track.enabled === "boolean" &&
        Number.isSafeInteger(track.streamIndex) &&
        isRecord(track.metadata) &&
        (track.metadata.isDefault === undefined || typeof track.metadata.isDefault === "boolean") &&
        (track.metadata.language === undefined || typeof track.metadata.language === "string") &&
        (track.metadata.title === undefined || typeof track.metadata.title === "string") &&
        parseAudioTrackProcessing(track.processing) !== undefined,
    )
  );
}

function migrateSnapshotAudio(snapshot: unknown): unknown {
  if (!isRecord(snapshot) || !isRecord(snapshot.audio) || !Array.isArray(snapshot.audio.tracks)) {
    return snapshot;
  }

  return {
    ...snapshot,
    audio: {
      ...snapshot.audio,
      tracks: snapshot.audio.tracks.map((track) => {
        if (!isRecord(track) || (track.metadata !== undefined && !isRecord(track.metadata))) {
          return track;
        }

        const { isDefault, language, metadata, title, ...settings } = track;
        const processing = migrateAudioTrackProcessing(settings.processing)?.processing;

        return {
          ...settings,
          ...(processing ? { processing } : {}),
          metadata: {
            ...(isDefault === undefined ? {} : { isDefault }),
            ...(language === undefined ? {} : { language }),
            ...(title === undefined ? {} : { title }),
            ...metadata,
          },
        };
      }),
    },
  };
}

function migrateBackupAudio(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.instances)) return value;

  return {
    ...value,
    instances: value.instances.map((instance) => {
      if (!isRecord(instance)) return instance;

      return {
        ...instance,
        snapshot: migrateSnapshotAudio(instance.snapshot),
        ...(Array.isArray(instance.exportAttempts)
          ? {
              exportAttempts: instance.exportAttempts.map((attempt) => {
                if (!isRecord(attempt)) return attempt;
                return {
                  ...attempt,
                  request: migrateRequestAudioTracks(attempt.request),
                  snapshot: migrateSnapshotAudio(attempt.snapshot),
                };
              }),
            }
          : {}),
      };
    }),
  };
}

function validateBackupHistory(value: unknown): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, "history")) return value;
  try {
    return { ...value, history: new WorkspaceHistory(value.history).snapshot() };
  } catch {
    const workspace = { ...value };
    delete workspace.history;
    return workspace;
  }
}

/** Stored export requests are replayed natively, so their audio tracks are migrated as well. */
function migrateRequestAudioTracks(request: unknown): unknown {
  if (!isRecord(request) || !Array.isArray(request.audioTracks)) return request;
  return {
    ...request,
    audioTracks: request.audioTracks.map((track) => migrateAudioTrackSelection(track) ?? track),
  };
}

function isExportAttempt(value: unknown): boolean {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !isFiniteNumber(value.capturedAt) ||
    (value.route !== "audio" &&
      value.route !== "fast" &&
      value.route !== "gif" &&
      value.route !== "optimized") ||
    !isRecord(value.request) ||
    !isRecord(value.output) ||
    typeof value.output.displayName !== "string" ||
    typeof value.output.displayPath !== "string" ||
    typeof value.output.outputId !== "string" ||
    !isSnapshot(value.snapshot) ||
    !isRecord(value.metrics) ||
    !(value.metrics.durationMs === null || isFiniteNumber(value.metrics.durationMs)) ||
    !isFiniteNumber(value.metrics.progressPercent) ||
    !isRecord(value.state)
  )
    return false;
  const status = value.state.status;
  if (!(["queued", "rendering", "completed", "failed", "canceled"] as unknown[]).includes(status))
    return false;
  return (
    status !== "completed" ||
    (isRecord(value.state.result) &&
      typeof value.state.result.displayName === "string" &&
      typeof value.state.result.displayPath === "string" &&
      typeof value.state.result.operationId === "string")
  );
}

function isBackup(value: unknown): value is WorkspaceRecoveryBackup {
  if (
    !isRecord(value) ||
    value.version !== 2 ||
    typeof value.id !== "string" ||
    typeof value.sessionId !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string" ||
    !(value.activeInstanceId === null || typeof value.activeInstanceId === "string") ||
    !Array.isArray(value.instances)
  )
    return false;

  const ids = new Set<string>();
  return value.instances.every(
    (instance) =>
      isRecord(instance) &&
      typeof instance.id === "string" &&
      !ids.has(instance.id) &&
      (ids.add(instance.id), true) &&
      (instance.origin === "source-import" || instance.origin === "duplicate") &&
      (instance.sourceAvailability === "available" ||
        instance.sourceAvailability === "deleted" ||
        instance.sourceAvailability === "missing") &&
      isSnapshot(instance.snapshot) &&
      (instance.importedAtMicros === undefined || isFiniteNumber(instance.importedAtMicros)) &&
      (instance.optimizedArguments === undefined ||
        typeof instance.optimizedArguments === "string") &&
      (instance.optimizedSettings === undefined ||
        (isRecord(instance.optimizedSettings) &&
          isRecord(instance.optimizedSettings.resolution) &&
          isFiniteNumber(instance.optimizedSettings.resolution.height) &&
          isFiniteNumber(instance.optimizedSettings.resolution.width) &&
          (instance.optimizedSettings.frameRate === undefined ||
            instance.optimizedSettings.frameRate === null ||
            isRecord(instance.optimizedSettings.frameRate)))) &&
      (instance.gifSettings === undefined ||
        (isRecord(instance.gifSettings) &&
          isRecord(instance.gifSettings.resolution) &&
          isFiniteNumber(instance.gifSettings.resolution.height) &&
          isFiniteNumber(instance.gifSettings.resolution.width) &&
          (instance.gifSettings.frameRate === undefined ||
            instance.gifSettings.frameRate === null ||
            isRecord(instance.gifSettings.frameRate)) &&
          (instance.gifSettings.gifPreset === undefined ||
            (typeof instance.gifSettings.gifPreset === "string" &&
              ["compact", "balanced", "highQuality", "custom"].includes(
                instance.gifSettings.gifPreset,
              ))) &&
          (instance.gifSettings.paletteColors === undefined ||
            (typeof instance.gifSettings.paletteColors === "number" &&
              [16, 32, 64, 128, 256].includes(instance.gifSettings.paletteColors))) &&
          (instance.gifSettings.paletteStatsMode === undefined ||
            (typeof instance.gifSettings.paletteStatsMode === "string" &&
              ["diff", "full"].includes(instance.gifSettings.paletteStatsMode))) &&
          (instance.gifSettings.dithering === undefined ||
            (typeof instance.gifSettings.dithering === "string" &&
              ["none", "bayer", "sierra2_4a"].includes(instance.gifSettings.dithering))))) &&
      Array.isArray(instance.exportAttempts) &&
      instance.exportAttempts.every(isExportAttempt),
  );
}

function readBackup(key: string): WorkspaceRecoveryBackup | null {
  try {
    const serialized = localStorage.getItem(key);
    if (!serialized) return null;
    const value: unknown = validateBackupHistory(migrateBackupAudio(JSON.parse(serialized)));
    return isBackup(value) ? value : null;
  } catch {
    return null;
  }
}

function writeBackup(key: string, backup: WorkspaceRecoveryBackup): void {
  try {
    localStorage.setItem(key, JSON.stringify(backup));
  } catch (error: unknown) {
    console.warn("[workspace-recovery] Recovery data could not be saved", error);
  }
}

function readCurrentBackup(): WorkspaceRecoveryBackup | null {
  return readBackup(CURRENT_KEY);
}

function readRecoveryCandidate(): WorkspaceRecoveryBackup | null {
  return readBackup(CANDIDATE_KEY);
}

function hasRecoverableWorkspace(
  backup: WorkspaceRecoveryBackup | null,
): backup is WorkspaceRecoveryBackup {
  return Boolean(backup && (backup.instances.length > 0 || backup.history?.operations.length));
}

function writeCurrentBackup(backup: WorkspaceRecoveryBackup): void {
  writeBackup(CURRENT_KEY, backup);
}

function promoteCurrentBackupToCandidate(): WorkspaceRecoveryBackup | null {
  const current = readCurrentBackup();
  try {
    if (hasRecoverableWorkspace(current))
      localStorage.setItem(CANDIDATE_KEY, JSON.stringify(current));
    else localStorage.removeItem(CANDIDATE_KEY);
  } catch (error: unknown) {
    console.warn("[workspace-recovery] Previous session could not be retained", error);
    return null;
  }
  return hasRecoverableWorkspace(current) ? current : null;
}

function clearWorkspaceRecovery(): void {
  try {
    localStorage.removeItem(CURRENT_KEY);
    localStorage.removeItem(CANDIDATE_KEY);
    localStorage.removeItem(DISMISSED_KEY);
  } catch (error: unknown) {
    console.warn("[workspace-recovery] Recovery data could not be cleared", error);
  }
}

function readDismissedCandidateId(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function writeDismissedCandidateId(candidateId: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, candidateId);
  } catch {
    // Storage unavailable — dismissal persistence is best-effort.
  }
}

function clearDismissedCandidateId(): void {
  try {
    localStorage.removeItem(DISMISSED_KEY);
  } catch {
    // Storage unavailable — best-effort.
  }
}

export {
  clearDismissedCandidateId,
  clearWorkspaceRecovery,
  promoteCurrentBackupToCandidate,
  readCurrentBackup,
  readDismissedCandidateId,
  readRecoveryCandidate,
  writeCurrentBackup,
  writeDismissedCandidateId,
};
