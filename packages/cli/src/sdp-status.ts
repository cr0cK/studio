import { join } from 'node:path';
import {
  readJournalSummary,
  readSdpState,
  sdpAwaiting,
  serverUrl,
  studioDirOf,
} from '@studio/server';
import type { z } from 'zod';
import type { Io } from './commands.js';
import { featurePages, readDecisions } from './sdp-decisions.js';
import {
  changedDesign,
  discoverStudio,
  fetchStatus,
  readText,
  requireFeature,
} from './sdp-project.js';
import { liveStatus, type statusInput } from './sdp-schemas.js';
import { isDirectory } from './studio-session.js';

function readStage(root: string): string | null {
  try {
    const value = JSON.parse(readText(join(root, 'design', 'studio.json')))?.stage;
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function offlineStatus(root: string, feature: string): z.infer<typeof liveStatus> {
  const dir = studioDirOf(root);
  const state = isDirectory(dir) ? readSdpState(dir) : { active: null, queued: null };
  const journal = isDirectory(dir) ? readJournalSummary(root, feature) : { open: null, last: null };
  const { open } = journal;
  const iteration = open && {
    ...open,
    state: open.state === 'planned' || open.state === 'working' ? 'failed' : open.state,
  };
  return liveStatus.parse({
    agent: 'none',
    starting: false,
    awaiting: sdpAwaiting(iteration?.state, {
      // Recovery surfaces an interrupted Refuse as a retry for the owner.
      refuseFailed: iteration?.state === 'refusing',
    }),
    findings: null,
    active: state.active,
    queued: state.queued?.feature ?? null,
    iteration,
    last: journal.last,
  });
}

export async function featureStatus(
  root: string,
  { feature }: z.infer<typeof statusInput>,
  io: Io,
) {
  const pages = featurePages(requireFeature(root, feature));
  const session = (await discoverStudio(root, io))?.session;
  const { starting: _starting, ...status } = session
    ? await fetchStatus(session, feature)
    : offlineStatus(root, feature);
  const { decisions } = readDecisions(root, { feature }, pages);
  return {
    ...status,
    running: session !== undefined,
    url: session ? serverUrl(session.port) : null,
    stage: readStage(root),
    dirty: (await changedDesign(root)).length > 0,
    pages: pages.length,
    states: pages.reduce((total, page) => total + page.states.length, 0),
    proposed: decisions.filter((decision) => decision.proposed).length,
  };
}
