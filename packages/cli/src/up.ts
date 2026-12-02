import { type ChildProcess, execFile, spawn } from 'node:child_process';
import {
  closeSync,
  constants,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadModel } from '@studio/core';
import {
  ensureGitignore,
  type RunningStudio,
  readDesignFiles,
  runInbox,
  runMcp,
  type StartOptions,
  StudioStartError,
  startStudio,
  studioDirOf,
} from '@studio/server';
import { cannotRun, EXIT, type Io, locate } from './commands.js';
import { writeFileReplacing } from './design-dir.js';
import { type ClaudeConfigPaths, readMobbinConfig } from './mobbin-config.js';

const exec = promisify(execFile);

/** What `studio up` needs from its surroundings; the real ones by default. */
export interface UpSeams {
  /** The output of `claude plugin list --json`; undefined when `claude` is not on the `PATH`. */
  pluginList?: () => Promise<string | undefined>;
  /** Runs `claude` in this terminal; the handle's `done` resolves with its exit code. */
  launch?: (args: string[], cwd: string) => { done: Promise<number>; stop: () => void };
  /** Where to find Claude's global configuration. */
  claudeConfig?: ClaudeConfigPaths | undefined;
  /** Opens a local HTML file by absolute path in the default browser; false when it cannot. */
  open?: (filePath: string) => Promise<boolean>;
  /** Ends the studio as Ctrl-C does, once the art director session is over. */
  stop?: AbortSignal;
  /** Studio's entry script; this process's by default. */
  entry?: string;
  pid?: number;
  webDir?: string;
  ports?: { first: number; last: number };
  pingDelayMs?: number;
  pingTimeoutMs?: number;
  isStudio?: (pid: number) => Promise<boolean>;
  referenceDownload?: StartOptions['referenceDownload'];
  /** Called once the server listens. */
  ready?: (studio: RunningStudio) => void;
}

const WEB_DIST = fileURLToPath(new URL('../../../apps/web/dist', import.meta.url));

async function defaultPluginList(): Promise<string | undefined> {
  try {
    return (await exec('claude', ['plugin', 'list', '--json'], { maxBuffer: 16 * 1024 * 1024 }))
      .stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function defaultLaunch(args: string[], cwd: string) {
  const child: ChildProcess = spawn('claude', args, { cwd, stdio: 'inherit' });
  const done = new Promise<number>((resolve) => {
    child.once('error', () => resolve(1));
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  return {
    done,
    stop: () => {
      child.kill('SIGTERM');
      // A session that ignores SIGTERM must not keep studio up running after its server closed.
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    },
  };
}

async function defaultOpen(filePath: string): Promise<boolean> {
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise((resolve) => {
    const child = spawn(command, [filePath], { stdio: 'ignore', detached: true });
    child.once('error', () => resolve(false));
    child.unref();
    child.once('exit', (code) => resolve(code === 0));
    setTimeout(() => resolve(true), 5000).unref(); // a launcher that stays up has opened it
  });
}

/** Why the art director cannot be started, or undefined (LIV §1, FND §8). */
async function preflight(seams: UpSeams): Promise<string | undefined> {
  let listed: string | undefined;
  try {
    listed = await (seams.pluginList ?? defaultPluginList)();
  } catch (error) {
    return `claude plugin list failed (${(error as Error).message.split('\n')[0]}): install the studio plugin as plugin/README.md says, or run studio up --no-agent`;
  }
  if (listed === undefined) {
    return 'claude is not on the PATH: install Claude Code (https://code.claude.com/docs), or run studio up --no-agent';
  }
  let installed = false;
  try {
    const plugins = JSON.parse(listed) as { id?: string; enabled?: boolean }[];
    installed = plugins.some((p) => p.id?.startsWith('studio@') === true && p.enabled !== false);
  } catch {
    // an output that is not the list: treated as no plugin
  }
  if (!installed) {
    return 'the studio plugin is not installed: from the studio repository run `claude plugin marketplace add .` then `claude plugin install studio@studio` (see plugin/README.md), or run studio up --no-agent';
  }
  return undefined;
}

function writeAgentConfig(root: string, studioDir: string, paths: ClaudeConfigPaths): void {
  const mobbin = readMobbinConfig(root, paths, (path) => readFileSync(path, 'utf8'));
  const mcpConfig = {
    mcpServers: {
      studio: { command: 'studio', args: ['mcp'] },
      ...(mobbin ? { mobbin } : {}),
    },
  };
  const settings = {
    permissions: {
      allow: [
        'mcp__studio__*',
        'Bash(studio:*)',
        'Read',
        'Glob',
        'Grep',
        'Edit(design/**)',
        'Write(design/**)',
        ...(mobbin
          ? [
              'mcp__mobbin__search_screens',
              'mcp__mobbin__search_flows',
              'mcp__mobbin__search_sections',
            ]
          : []),
      ],
      deny: [
        'Edit(design/.studio/**)',
        'Write(design/.studio/**)',
        // A recursive Read deny (**) would block the images in design/.studio/references/.
        // Extend this list for every file Studio adds at the top level of design/.studio/.
        // session.json and open.html hold the session token. mcp.json may hold the Mobbin entry.
        'Read(design/.studio/session.json)',
        'Read(design/.studio/mcp.json)',
        'Read(design/.studio/settings.json)',
        'Read(design/.studio/open.html)',
        'Read(design/.studio/*.tmp)',
        'Read(design/.studio/lock*)',
        'Read(design/.studio/*.jsonl)',
        'Read(design/.studio/references.sequence)',
      ],
    },
  };
  writeFileReplacing(
    join(studioDir, 'mcp.json'),
    `${JSON.stringify(mcpConfig, null, 2)}\n`,
    mobbin ? 0o600 : undefined,
  );
  writeFileReplacing(join(studioDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
}

/** `studio up [--no-agent] [--inbox] [--open]` (LIV §1). */
export async function runUp(args: string[], io: Io): Promise<number> {
  let noAgent = false;
  let inbox = false;
  let open = false;
  for (const arg of args) {
    if (arg === '--no-agent') noAgent = true;
    else if (arg === '--inbox') inbox = true;
    else if (arg === '--open') open = true;
    else
      return cannotRun(
        io,
        arg.startsWith('-') ? `unknown option ${arg}` : `unexpected argument ${arg}`,
      );
  }
  if (noAgent && inbox)
    return cannotRun(io, '--inbox needs an art director session; drop --no-agent');
  const seams = io.up ?? {};
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const root = where.root;
  const loaded = loadModel(readDesignFiles(root));
  if (loaded.fatal) return cannotRun(io, loaded.fatal.message);
  if (!noAgent) {
    const missing = await preflight(seams);
    if (missing) return cannotRun(io, missing);
  }

  // The ignore lines come before any file under `.studio/`, `.render/` or `.export/`.
  ensureGitignore(root);
  let finish!: (code: number) => void;
  const stopped = new Promise<number>((resolve) => {
    finish = resolve;
  });
  let studio: RunningStudio;
  try {
    studio = await startStudio({
      root,
      ...(seams.pid === undefined ? {} : { pid: seams.pid }),
      mode: inbox ? 'inbox' : 'channel',
      agent: !noAgent,
      entry: seams.entry ?? realpathSync(process.argv[1] ?? ''),
      webDir: seams.webDir ?? WEB_DIST,
      ...(seams.ports ? { ports: seams.ports } : {}),
      ...(seams.pingDelayMs === undefined ? {} : { pingDelayMs: seams.pingDelayMs }),
      ...(seams.pingTimeoutMs === undefined ? {} : { pingTimeoutMs: seams.pingTimeoutMs }),
      ...(seams.isStudio ? { isStudio: seams.isStudio } : {}),
      ...(seams.referenceDownload && { referenceDownload: seams.referenceDownload }),
      onLockLost: () => {
        io.stderr('studio: another studio took the lock; stopping\n');
        finish(EXIT.cannotRun);
      },
    });
  } catch (error) {
    if (error instanceof StudioStartError) return cannotRun(io, error.message);
    throw error;
  }
  let agent: { done: Promise<number>; stop: () => void } | undefined;
  let agentRunning = false;
  let finished = false;
  let openFile: string | undefined;
  // Ctrl-C belongs to the art director while its session runs; the studio then stops on SIGTERM only.
  const onSigint = () => {
    if (agentRunning) return;
    finished = true;
    finish(EXIT.ok);
  };
  const onSigterm = () => {
    finished = true;
    agent?.stop();
    finish(EXIT.ok);
  };
  const onAbort = () => {
    finished = true;
    agent?.stop();
    finish(EXIT.ok);
  };
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  seams.stop?.addEventListener('abort', onAbort);
  if (seams.stop?.aborted) onAbort();

  try {
    io.stdout(`studio is at ${studio.url}\n`);
    seams.ready?.(studio);
    const studioDir = studioDirOf(root);
    if (open) {
      let opened: boolean;
      try {
        // Keep the session token in an owner-only file and out of the opener's command line.
        const path = join(studioDir, 'open.html');
        rmSync(path, { force: true });
        const flags =
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
        const fd = openSync(path, flags, 0o600);
        openFile = path;
        try {
          const url = studio.url
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;');
          writeFileSync(
            fd,
            `<!doctype html>\n<meta http-equiv="refresh" content="0;url=${url}">\n` +
              `<a href="${url}">Open Studio</a>\n`,
          );
        } finally {
          closeSync(fd);
        }
        opened = await (seams.open ?? defaultOpen)(path);
      } catch {
        opened = false;
      }
      if (!opened) io.stderr('studio: warning: could not open the browser; open the URL above\n');
    }
    if (!noAgent && !finished) {
      writeAgentConfig(
        root,
        studioDir,
        seams.claudeConfig ?? { home: homedir(), configDir: process.env.CLAUDE_CONFIG_DIR },
      );
      const prompt = `Use the studio:direct skill: a studio up session${inbox ? ' in inbox mode' : ''}.`;
      // The prompt comes first: the channel flag takes every argument after it.
      const claudeArgs = [
        prompt,
        '--mcp-config',
        'design/.studio/mcp.json',
        '--strict-mcp-config',
        '--settings',
        'design/.studio/settings.json',
        ...(inbox ? [] : ['--dangerously-load-development-channels', 'server:studio']),
      ];
      agent = (seams.launch ?? defaultLaunch)(claudeArgs, root);
      agentRunning = true;
      void agent.done.then(() => {
        agentRunning = false;
        studio.agentEnded();
        io.stdout(
          `The art director session ended. studio is still at ${studio.url}. Ctrl-C to stop.\n`,
        );
      });
    }
    return await stopped;
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    seams.stop?.removeEventListener('abort', onAbort);
    try {
      if (openFile) rmSync(openFile, { force: true });
    } finally {
      await studio.close();
    }
  }
}

/** `studio mcp`: the studio MCP server on stdio (LIV §4). */
export async function runMcpCommand(args: string[], io: Io): Promise<number> {
  if (args.length > 0) return cannotRun(io, `mcp takes no argument, got ${args[0]}`);
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  return runMcp({
    studioDir: studioDirOf(where.root),
    stdin: io.stdin ?? process.stdin,
    stdout: io.stdoutStream ?? process.stdout,
    stderr: io.stderr,
  });
}

/** `studio inbox [--wait]` (LIV §4). */
export async function runInboxCommand(args: string[], io: Io): Promise<number> {
  let wait = false;
  for (const arg of args) {
    if (arg === '--wait') wait = true;
    else
      return cannotRun(
        io,
        arg.startsWith('-') ? `unknown option ${arg}` : `unexpected argument ${arg}`,
      );
  }
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  return runInbox({
    studioDir: studioDirOf(where.root),
    wait,
    stdout: io.stdout,
    stderr: io.stderr,
  });
}
