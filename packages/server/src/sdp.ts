import {
  closeSync,
  constants,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { ApiError, text } from './arguments.js';
import type { IterationRecord } from './iterations.js';
import { studioDirOf } from './session.js';
import { openLog, readLines } from './store.js';

const featureName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const specCode = /^[A-Z][A-Z0-9]{1,7}$/;
const openStates = ['planned', 'working', 'ready', 'failed', 'accepting', 'refusing'];
const endedStates = ['accepted', 'refused', 'abandoned'];

export type SdpOpen = { feature: string; spec: string; code: string };
export interface SdpState {
  active: string | null;
  queued: SdpOpen | null;
}

export function sdpAwaiting(
  state: IterationRecord['outcome'] | undefined,
  {
    refuseFailed = false,
    hasPendingOwnerAction = (): boolean => false,
    agentEnded = false,
    hasPendingAgentEvent = (): boolean => false,
  } = {},
): 'owner' | 'agent' | null {
  if (
    state === 'ready' ||
    state === 'failed' ||
    (state === 'refusing' && refuseFailed) ||
    hasPendingOwnerAction()
  ) {
    return 'owner';
  }
  if (!agentEnded && (state === 'planned' || state === 'working' || hasPendingAgentEvent())) {
    return 'agent';
  }
  return null;
}

export function sdpFeature(input: unknown): string {
  const feature = text(input, 'feature');
  if (!featureName.test(feature))
    throw new ApiError('invalid-argument', 'feature must be kebab-case');
  return feature;
}

export function sdpOpenFields(body: Record<string, unknown>): SdpOpen {
  const feature = sdpFeature(body.feature);
  const code = text(body.code, 'code');
  if (!specCode.test(code)) throw new ApiError('invalid-argument', 'invalid spec code');
  const spec = text(body.spec, 'spec', 4096);
  if (/\p{Cc}/u.test(spec))
    throw new ApiError('invalid-argument', 'spec contains a control character');
  return { feature, spec, code };
}

export function readSdpState(studioDir: string): SdpState {
  try {
    const fd = openLog(join(studioDir, 'state.json'), constants.O_RDONLY);
    try {
      const state = JSON.parse(readFileSync(fd, 'utf8')) as {
        active?: unknown;
        queued?: Record<string, unknown>;
      } | null;
      const active =
        typeof state?.active === 'string' && state.active.length > 0 ? state.active : null;
      let queued: SdpOpen | null = null;
      if (state?.queued) {
        try {
          queued = sdpOpenFields(state.queued);
        } catch {
          // Earlier state files only tracked the active feature.
        }
      }
      return { active, queued };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { active: null, queued: null };
  }
}

export function writeSdpState(studioDir: string, state: SdpState): void {
  const path = join(studioDir, 'state.json');
  const temp = `${path}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  try {
    writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function isOpenIteration(record: IterationRecord): boolean {
  return openStates.includes(record.outcome);
}

export function readIterationJournal(
  file: string,
  options?: { repairTail: boolean },
): IterationRecord[] {
  type JournalRecord = Omit<IterationRecord, 'outcome' | 'feature'> & {
    outcome?: IterationRecord['outcome'];
    feature?: string | null;
  };
  return readLines<JournalRecord | null>(file, options)
    .filter((record): record is JournalRecord => !!record && Number.isSafeInteger(record.id))
    .map(({ outcome, feature, ...record }) => ({
      ...record,
      feature: feature ?? null,
      // Legacy and unknown outcomes describe unfinished work.
      outcome:
        outcome && (openStates.includes(outcome) || endedStates.includes(outcome))
          ? outcome
          : 'planned',
    }));
}

/** Reads the final record per iteration without changing the journal or running recovery. */
export function readJournalSummary(root: string, feature?: string) {
  const latest = new Map<number, IterationRecord>();
  for (const record of readIterationJournal(join(studioDirOf(root), 'iterations.jsonl'), {
    repairTail: false,
  })) {
    latest.delete(record.id);
    latest.set(record.id, record);
  }
  const records = [...latest.values()];
  const open = records.findLast(isOpenIteration);
  const last =
    feature === undefined
      ? undefined
      : records.findLast((record) => record.feature === feature && !isOpenIteration(record));
  return {
    open: open ? { id: open.id, state: open.outcome, feature: open.feature } : null,
    last: last ? { id: last.id, outcome: last.outcome } : null,
  };
}

export function featurePageIds(root: string, feature: string): Set<string> {
  const pages = join(root, 'design', 'pages');
  const dir = join(pages, feature);
  try {
    if (!lstatSync(pages).isDirectory() || !lstatSync(dir).isDirectory()) return new Set();
    return new Set(
      readdirSync(dir, { withFileTypes: true })
        .filter((file) => file.isFile() && file.name.endsWith('.json'))
        .map((file) => file.name.slice(0, -5)),
    );
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENAMETOOLONG') return new Set();
    throw error;
  }
}
