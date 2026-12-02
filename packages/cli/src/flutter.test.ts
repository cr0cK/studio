import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { type Critic, main } from './index.js';
import { addDemoFonts, noBrowserReferences } from './test-support.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const GOLDEN = fileURLToPath(new URL('../../core/fixtures/handoff/tokens.dart', import.meta.url));
const TIMEOUT = 600_000;
const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// Only a missing binary skips: an installed Flutter that fails or hangs fails the test.
const hasFlutter =
  (
    spawnSync('flutter', ['--version'], { stdio: 'ignore', timeout: 120_000 }).error as
      | NodeJS.ErrnoException
      | undefined
  )?.code !== 'ENOENT';
if (!hasFlutter) {
  console.warn('tokens.dart is not analyzed: flutter is not on the PATH (HOF-P1 acceptance)');
}

const NO_BROWSER: Critic = {
  runRenderChecks: async () => [],
  renderPictures: async () => ({ written: [], findings: [] }),
  renderReferences: noBrowserReferences,
};

const USES = (extra: string) => `import 'tokens.dart';

final Object used = [
  StudioColors.light.primary,
  StudioColors.dark.onSurface,
  StudioSpace.s4,
  StudioSize.iconMd,
  StudioRadius.md,
  StudioElevation.light.sm,
  StudioType.body,
  ${extra}
];
`;

describe('tokens.dart', () => {
  test.skipIf(!hasFlutter)(
    hasFlutter
      ? 'passes flutter analyze in a small Flutter package that uses each class'
      : 'passes flutter analyze (skipped: flutter is not on the PATH)',
    async () => {
      // The tokens of an export of the demo model, and the golden file with its keyword names,
      // alpha colors, layered and aliased shadows.
      const project = mkdtempSync(join(tmpdir(), 'studio-flutter-'));
      made.push(project);
      cpSync(FIXTURE, join(project, 'design'), { recursive: true });
      addDemoFonts(join(project, 'design'));
      const git = (...args: string[]) => spawnSync('git', args, { cwd: project });
      git('init', '-q');
      const code = await main(['export', 'notes', '--out', join(project, 'out')], {
        cwd: project,
        critic: NO_BROWSER,
        stdout: () => {},
        stderr: () => {},
      });
      expect(code).toBe(0);

      const pkg = join(project, 'check');
      mkdirSync(join(pkg, 'lib', 'demo'), { recursive: true });
      mkdirSync(join(pkg, 'lib', 'golden'), { recursive: true });
      writeFileSync(
        join(pkg, 'pubspec.yaml'),
        "name: studio_tokens_check\npublish_to: none\nenvironment:\n  sdk: '>=3.0.0'\ndependencies:\n  flutter:\n    sdk: flutter\n",
      );
      writeFileSync(
        join(pkg, 'lib', 'demo', 'tokens.dart'),
        readFileSync(join(project, 'out', 'tokens', 'tokens.dart')),
      );
      writeFileSync(join(pkg, 'lib', 'golden', 'tokens.dart'), readFileSync(GOLDEN));
      writeFileSync(join(pkg, 'lib', 'demo', 'use.dart'), USES(''));
      writeFileSync(
        join(pkg, 'lib', 'golden', 'use.dart'),
        USES(
          'StudioColors.light.default_,\n  StudioColors.dark.light_,\n  StudioElevation.dark.layered,\n  StudioElevation.light.tinted,',
        ),
      );
      const flutter = (args: string[]) =>
        spawnSync('flutter', ['--suppress-analytics', ...args], {
          cwd: pkg,
          encoding: 'utf8',
          timeout: TIMEOUT - 60_000,
        });
      let pub = flutter(['pub', 'get', '--offline']);
      if (pub.status !== 0) pub = flutter(['pub', 'get']);
      expect(pub.status, `${pub.stdout}${pub.stderr}`).toBe(0);
      const analyze = flutter(['analyze', '--no-pub']);
      expect(analyze.status, `${analyze.stdout}${analyze.stderr}`).toBe(0);
    },
    TIMEOUT,
  );
});
