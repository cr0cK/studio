import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** A reason `studio up` cannot start: printed, exit 2. */
export class StudioStartError extends Error {}

/** Refuses a tracked store before Studio reads or writes its local state. */
export async function assertUntrackedStore(root: string, commandName: string): Promise<void> {
  await assertUntrackedPath(root, ':(icase)design/.studio', [], commandName);
  // The root index does not list the contents of a nested repository or submodule.
  await assertUntrackedPath(root, ':(icase).studio', ['-C', 'design'], commandName);
}

async function assertUntrackedPath(
  root: string,
  pathspec: string,
  gitOptions: string[],
  commandName: string,
): Promise<void> {
  const args = [...gitOptions, 'ls-files', '-z', '--', pathspec];
  let tracked: string;
  try {
    tracked = (await run('git', args, { cwd: root })).stdout;
  } catch (cause) {
    throw new StudioStartError(
      `${commandName} needs a git checkout. The tracked-store check could not run.`,
      { cause },
    );
  }
  if (tracked !== '') {
    const command = ['git', ...gitOptions, 'rm', '-r', '-f', '--', `'${pathspec}'`].join(' ');
    throw new StudioStartError(
      `design/.studio/ is tracked by git, so its events could come from the repository. Run ${command} (the files go too), then studio up again.`,
    );
  }
}
