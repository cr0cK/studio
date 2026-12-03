import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema, type Progress } from '@modelcontextprotocol/sdk/types.js';
import type { Finding } from '@studio/core';
import { BrowserUnavailable } from '@studio/critic';
import { afterEach, expect, test, vi } from 'vitest';
import type { Io } from './commands.js';
import { createSdpMcp } from './sdp-mcp.js';
import * as projectApi from './sdp-project.js';
import { cleanupSdp, commit, expectCall, project, spec } from './sdp-test-support.js';
import { addDemoFonts, noBrowserReferences } from './test-support.js';

afterEach(cleanupSdp);

async function withClient(io: Io, use: (client: Client) => Promise<void>) {
  const server = createSdpMcp(io, { progressIntervalMs: 5 });
  const client = new Client({ name: 'sdp-test', version: '0.0.0' });
  const [toServer, toClient] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(toClient);
    await client.connect(toServer);
    await client.listTools();
    await use(client);
  } finally {
    await client.close();
    await server.close();
  }
}

test('open sends increasing progress, serializes export, and captures subcommand output', async () => {
  const root = project({ design: true });
  let release = () => {};
  const preflight = new Promise<undefined>((resolve) => {
    release = () => resolve(undefined);
  });
  const pluginList = vi.fn(() => preflight);
  const stdout = vi.fn();
  const stderr = vi.fn();
  await withClient({ cwd: root, stdout, stderr, up: { pluginList } }, async (client) => {
    const progress: Progress[] = [];
    const opening = client.callTool(
      { name: 'open', arguments: { feature: 'orders', spec } },
      CallToolResultSchema,
      { onprogress: (notice) => progress.push(notice), timeout: 30_000 },
    );
    let exported = false;
    const exporting = expectCall(
      client,
      'export',
      { feature: 'notes', out: '..' },
      {
        code: 'invalid-path',
        message: expect.stringContaining('outside'),
      },
    ).then(() => {
      exported = true;
    });
    try {
      // Progress starts with the call, before open reaches the preflight: wait for both, with
      // room for a slow runner.
      const slow = { timeout: 10_000 }; // both polls together stay under the 30 s call timeout
      await expect.poll(() => pluginList.mock.calls.length, slow).toBe(1);
      const held = progress.length;
      await expect.poll(() => progress.length, slow).toBeGreaterThanOrEqual(held + 2);
      expect(pluginList).toHaveBeenCalledOnce();
      expect(exported).toBe(false);
      expect(progress).toEqual(
        progress.map((_, index) => ({
          progress: index + 1,
          message: 'Opening the feature',
        })),
      );
    } finally {
      release();
      await exporting;
    }
    const message =
      'studio: claude is not on the PATH: install Claude Code (https://code.claude.com/docs), or run studio up --no-agent';
    const structuredContent = { code: 'studio-failed', message };
    expect(await opening).toEqual({
      isError: true,
      structuredContent,
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    });
    const count = progress.length;
    await delay(25);
    expect(progress).toHaveLength(count);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });
});

test('cancellation interrupts open while a live studio has not published its session', async () => {
  const root = project({ design: true });
  const discover = vi.spyOn(projectApi, 'discoverStudio').mockResolvedValue({
    pid: process.pid,
    session: undefined,
  });
  const controller = new AbortController();
  try {
    await withClient({ cwd: root, stdout: vi.fn(), stderr: vi.fn() }, async (client) => {
      const opening = client.callTool(
        { name: 'open', arguments: { feature: 'orders', spec } },
        CallToolResultSchema,
        { signal: controller.signal, timeout: 5000 },
      );
      void opening.catch(() => undefined);
      await expect.poll(() => discover.mock.calls.length).toBeGreaterThan(1);
      controller.abort(new Error('Cancel open'));
      await expect(opening).rejects.toThrow('Cancel open');
      expect(
        await client.callTool(
          { name: 'export', arguments: { feature: 'notes', out: '..' } },
          CallToolResultSchema,
          { timeout: 2000 },
        ),
      ).toMatchObject({ isError: true, structuredContent: { code: 'invalid-path' } });
    });
  } finally {
    controller.abort();
    discover.mockRestore();
  }
});

test('maps HOF destination, live lock, check findings and unavailable browser to typed errors', async () => {
  const root = project({ design: true });
  addDemoFonts(join(root, 'design'));
  commit(root, 'fixture fonts');
  const finding: Finding = {
    check: 'axe',
    severity: 'error',
    file: 'design/layout/app.json',
    message: 'missing label',
  };
  const runRenderChecks = vi.fn(async () => [finding]);
  const stdout = vi.fn();
  const stderr = vi.fn();
  await withClient(
    {
      cwd: root,
      stdout,
      stderr,
      critic: {
        runRenderChecks,
        renderPictures: async () => ({ written: [], findings: [] }),
        renderReferences: noBrowserReferences,
      },
    },
    async (client) => {
      const notes = { feature: 'notes' };
      await expectCall(
        client,
        'export',
        { ...notes, out: 'design' },
        {
          code: 'invalid-path',
          message: `${join(root, 'design')} contains design/`,
        },
      );
      writeFileSync(join(root, 'handoff.lock'), `${process.pid}\n`);
      runRenderChecks.mockResolvedValueOnce([]);
      await expectCall(
        client,
        'export',
        { ...notes, out: 'handoff' },
        {
          code: 'busy',
          message: `${join(root, 'handoff.lock')} is held by another export (pid ${process.pid})`,
        },
      );
      await expectCall(client, 'export', notes, {
        code: 'check-failed',
        message: 'notes does not check; nothing was exported',
        findings: [finding],
      });
      runRenderChecks.mockRejectedValueOnce(new BrowserUnavailable('cannot start Chromium'));
      await expectCall(client, 'export', notes, {
        code: 'studio-failed',
        message: expect.stringContaining('cannot start Chromium'),
      });
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
    },
  );
});
