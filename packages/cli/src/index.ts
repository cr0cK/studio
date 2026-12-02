import { type Io, runCheck, runFixtures, runIa, runInit } from './commands.js';

export type { Io } from './commands.js';
export { EXIT, formatFinding } from './commands.js';

export const HELP = `studio <command>

Commands:
  init                         Write design/ from the seed catalog, at stage ia
  fixtures                     Rewrite the derived fixture sets of every entity
  check [<page>...] [--json]   Run the model checks of design/ (no rendering yet)
  ia                           Rewrite design/IA.md from the model
`;

/** Runs a studio command and returns its exit code. */
export function main(argv: string[], io: Io): number {
  const [command, ...args] = argv;
  switch (command) {
    case 'init':
      return runInit(args, io);
    case 'fixtures':
      return runFixtures(args, io);
    case 'check':
      return runCheck(args, io);
    case 'ia':
      return runIa(args, io);
    default:
      (command === undefined || command === '--help' || command === 'help' ? io.stdout : io.stderr)(
        HELP,
      );
      return command === undefined || command === '--help' || command === 'help' ? 0 : 2;
  }
}
