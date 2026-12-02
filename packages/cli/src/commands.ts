import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkModel, type Finding, hasErrors, loadModel, renderIA } from '@studio/core';
import { findDesignRoot, inGitRepository, readDesignFiles } from './design-dir.js';

export interface Io {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** Exit codes: 0 done, 1 the model has errors, 2 studio could not run. */
export const EXIT = { ok: 0, errors: 1, cannotRun: 2 } as const;

function cannotRun(io: Io, message: string): number {
  io.stderr(`studio: ${message}\n`);
  return EXIT.cannotRun;
}

/** The design root, or the reason the command cannot run. */
function locate(io: Io): { root: string } | { error: string } {
  const root = findDesignRoot(io.cwd);
  if (!root) return { error: 'no design/ found; run studio init' };
  if (!inGitRepository(root)) return { error: 'not a git repository' };
  return { root };
}

export function formatFinding(f: Finding): string {
  const where =
    f.pointer !== undefined
      ? `${f.file}#${f.pointer}`
      : f.line !== undefined
        ? `${f.file}:${f.line}`
        : f.file;
  const scope = [f.page, f.state].filter(Boolean).join(' ');
  return `${f.severity.padEnd(7)} ${f.check.padEnd(20)} ${where}${scope ? ` (${scope})` : ''}  ${f.message}`;
}

function summary(findings: readonly Finding[]): string {
  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.length - errors;
  if (findings.length === 0) return 'no findings\n';
  return `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}\n`;
}

/** `studio check [<page>...] [--json]`: the model checks, without rendering. */
export function runCheck(args: string[], io: Io): number {
  const pages: string[] = [];
  let json = false;
  for (const arg of args) {
    if (arg === '--json') json = true;
    else if (arg.startsWith('-')) return cannotRun(io, `unknown option ${arg}`);
    else pages.push(arg);
  }
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const result = checkModel(readDesignFiles(where.root), {
    pages: pages.length > 0 ? pages : undefined,
  });
  if (result.fatal) return cannotRun(io, result.fatal.message);
  if (json) io.stdout(`${JSON.stringify(result.findings, null, 2)}\n`);
  else {
    for (const f of result.findings) io.stdout(`${formatFinding(f)}\n`);
    io.stdout(summary(result.findings));
  }
  return hasErrors(result.findings) ? EXIT.errors : EXIT.ok;
}

/** `studio ia`: rewrites `design/IA.md` from the model. */
export function runIa(args: string[], io: Io): number {
  if (args.length > 0) return cannotRun(io, `ia takes no argument, got ${args[0]}`);
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const { model, findings, fatal } = loadModel(readDesignFiles(where.root));
  if (fatal) return cannotRun(io, fatal.message);
  if (hasErrors(findings)) {
    for (const f of findings) io.stdout(`${formatFinding(f)}\n`);
    io.stderr('studio: the model does not load; fix it before generating design/IA.md\n');
    return EXIT.errors;
  }
  writeFileSync(join(where.root, 'design', 'IA.md'), renderIA(model));
  io.stdout('wrote design/IA.md\n');
  return EXIT.ok;
}
