#!/usr/bin/env node
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { addDemoFonts } from '../../cli/dist/test-support.js';

const demo = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const kept = new Set(['.studio', '.gitignore', '.render'].map((name) => join(demo, name)));

if (process.argv[2] === 'plugin') {
  process.stdout.write(`${process.env.FAKE_CLAUDE_PLUGINS}\n`);
} else {
  await run();
}

function record(fields) {
  appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(fields)}\n`);
}

async function post(tool, body) {
  const { port, token } = JSON.parse(readFileSync('design/.studio/session.json', 'utf8'));
  const response = await fetch(`http://127.0.0.1:${port}/agent/${tool}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`${tool}: ${response.status} ${await response.text()}`);
  const result = await response.json();
  record({ type: tool, body, result });
  return result;
}

function plan(feature, reason) {
  return post('plan', { level: 'page', targets: [feature], reason });
}

async function run() {
  process.stdout.write(
    `${JSON.stringify({ type: 'system', subtype: 'init', session_id: `sdp-test-${process.pid}` })}\n`,
  );
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let first = true;
  let feature;
  for await (const line of lines) {
    const input = JSON.parse(line);
    const content = input.message?.content?.[0];
    if (input.type !== 'user' || input.message.role !== 'user' || content?.type !== 'text') {
      throw new Error('expected a stream-json user message');
    }
    if (first) {
      first = false;
      await post('hello', {});
      continue;
    }

    const { id, kind, payload } = JSON.parse(content.text);
    record({ type: 'event', id, kind, payload });
    const { build } = JSON.parse(readFileSync(process.env.FAKE_CLAUDE_CONTROL, 'utf8'));
    if (kind === 'open') {
      feature = payload.feature;
      await post('reply', { text: `Proposing the IA for ${feature}` });
      const { iteration } = await plan(feature, 'Propose the feature IA');
      const path = `design/.render/ia-${feature}.md`;
      mkdirSync('design/.render', { recursive: true });
      writeFileSync(path, `# IA for ${feature}\n\nPages, states and navigation.\n`);
      record({ type: 'write', path });
      await post('checkpoint', { iteration, step: 'IA', artifacts: [{ label: 'IA', path }] });
    } else if (kind === 'checkpoint' && payload.step === 'IA' && payload.action === 'accept') {
      const stage = JSON.parse(readFileSync('design/studio.json', 'utf8')).stage;
      if (build === 'demo' && stage !== 'pages') {
        const { iteration } = await plan(feature, 'Build the demo feature');
        // Home alone fails studio check: the layout links to Notes, which also holds the sample.
        cpSync(demo, 'design', { recursive: true, filter: (source) => !kept.has(source) });
        addDemoFonts('design');
        record({ type: 'write', path: 'design/', fixture: 'notes' });
        await post('ready', { iteration, summary: 'Build the demo feature' });
      } else {
        await post('reply', { text: `The ${feature} IA was accepted` });
      }
    } else if (kind === 'message' && payload.text === 'ask') {
      await post('ask', { question: 'Which feature first?', options: ['home', 'settings'] });
    } else if (kind === 'answer' || kind === 'iteration') {
      await post('reply', { text: `Received ${kind} ${id}` });
    }
    await post('ack', { id });
  }
}
