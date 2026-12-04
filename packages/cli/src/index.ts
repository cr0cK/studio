import {
  type Io,
  runCheck,
  runExtract,
  runFixtures,
  runFontInstall,
  runIa,
  runImpact,
  runInit,
  runRender,
} from './commands.js';
import { runCompare } from './compare.js';
import { runExport } from './export.js';
import { runDown, runInboxCommand, runMcpCommand, runUp, runUrl } from './up.js';

export type { Critic, Io } from './commands.js';
export { EXIT, formatFinding } from './commands.js';

export const HELP = `studio <command>

Commands:
  init [--extract <path>...]   Write design/ from the seed catalog, at stage ia; with
                               --extract, also scan the paths (Dart, CSS) into design/extract/
  extract <path>...            Scan the paths again; writes only design/extract/
  fixtures                     Rewrite the derived fixture sets of every entity
  font-install <source> [--direction <n>]
                               Install a font or its LICENSE/OFL file under design/fonts/
  check [<page>...] [--changed] [--quick] [--json]
                               Run the model checks and the render checks of design/
  render <page>[#<STATE>] [--viewport <id or width>] [--theme light|dark] [--out <dir>] [--json]
  render --all [--out <dir>]   Write the pictures of the states (and a contact sheet)
  impact <target> [--json]     The pages that use a component, token, entity, archetype,
                               pattern, the layout, or a file of design/
  ia                           Rewrite design/IA.md from the model
  export <feature> [--out <dir>] [--commit <sha>]
                               Write the handoff bundle of a feature (default design/.export/<feature>/)
  compare <bundle> <shots> [--states <ids>] [--themes <list>] [--viewports <ids>]
          [--max-diff <percent>] [--json]
                               Compare screenshots with the references of a bundle (no design/ needed)
  up [--no-agent] [--inbox] [--open] [--detach]
                               Start the live studio and the art director's Claude Code session
  down                         Stop a detached studio
  url                          Print the running studio's owner URL
  mcp [--sdp]                  The studio MCP server on stdio (SDP tools with --sdp)
  inbox [--wait]               Print the first event not acknowledged, as one JSON line
`;

/** Runs a studio command and returns its exit code. */
export async function main(argv: string[], io: Io): Promise<number> {
  const [command, ...args] = argv;
  switch (command) {
    case 'init':
      return runInit(args, io);
    case 'extract':
      return runExtract(args, io);
    case 'fixtures':
      return runFixtures(args, io);
    case 'font-install':
      return runFontInstall(args, io);
    case 'check':
      return runCheck(args, io);
    case 'render':
      return runRender(args, io);
    case 'impact':
      return runImpact(args, io);
    case 'up':
      return runUp(args, io);
    case 'down':
      return runDown(args, io);
    case 'url':
      return runUrl(args, io);
    case 'mcp':
      return runMcpCommand(args, io);
    case 'inbox':
      return runInboxCommand(args, io);
    case 'ia':
      return runIa(args, io);
    case 'export':
      return runExport(args, io);
    case 'compare':
      return runCompare(args, io);
    default:
      (command === undefined || command === '--help' || command === 'help' ? io.stdout : io.stderr)(
        HELP,
      );
      return command === undefined || command === '--help' || command === 'help' ? 0 : 2;
  }
}
