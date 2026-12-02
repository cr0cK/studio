import { join } from 'node:path';
import { readJournalSummary, studioDirOf } from '@studio/server';
import { z } from 'zod';
import { EXIT, type Io } from './commands.js';
import { type ExportRefusal, runExport } from './export.js';
import { SdpError } from './sdp-error.js';
import { outputPath } from './sdp-paths.js';
import {
  captureIo,
  changedDesign,
  discoverStudio,
  fetchStatus,
  readText,
  requireFeature,
} from './sdp-project.js';
import type { ErrorCode, exportInput } from './sdp-schemas.js';
import { isDirectory } from './studio-session.js';

const refusalCode: Record<ExportRefusal['kind'], ErrorCode> = {
  stage: 'stage',
  'unknown-feature': 'unknown-feature',
  destination: 'invalid-path',
  busy: 'busy',
  'check-failed': 'check-failed',
  other: 'studio-failed',
};

export async function exportFeature(
  root: string,
  { feature, out }: z.infer<typeof exportInput>,
  io: Io,
) {
  requireFeature(root, feature);
  const path = outputPath(root, out ?? join('design', '.export', feature));
  const session = (await discoverStudio(root, io))?.session;
  const iteration = session
    ? (await fetchStatus(session, feature)).iteration
    : isDirectory(studioDirOf(root))
      ? readJournalSummary(root).open
      : null;
  if (iteration) throw new SdpError('busy', `iteration ${iteration.id} is open`);

  const dirty = await changedDesign(root);
  if (dirty.length > 0) {
    throw new SdpError('check-failed', `uncommitted design files:\n${dirty.join('\n')}`);
  }

  let refusal: ExportRefusal | undefined;
  const captured = captureIo(io, root);
  captured.io.exportRefusal = (value) => {
    refusal = value;
  };
  const args = [
    feature,
    '--commit',
    'HEAD',
    ...(out === undefined ? [] : ['--out', path.absolute]),
  ];
  if ((await runExport(args, captured.io)) !== EXIT.ok) {
    if (!refusal) throw new SdpError('studio-failed', captured.stderr().trim());
    throw new SdpError(refusalCode[refusal.kind], refusal.message, refusal.findings);
  }
  // The bundle records the exact HEAD resolved by HOF, even if HEAD has since moved.
  const { head } = z
    .object({ head: z.string() })
    .parse(JSON.parse(readText(join(path.absolute, 'bundle.json'))));
  const manifest = join('reference', 'manifest.json');
  const references = z
    .array(z.unknown())
    .parse(JSON.parse(readText(join(path.absolute, manifest))));
  return {
    bundle: path.name,
    head,
    references: {
      count: references.length,
      index: join(path.name, 'reference', 'index.html'),
      manifest: join(path.name, manifest),
    },
  };
}
