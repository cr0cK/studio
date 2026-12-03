#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

if (process.argv[2] === 'plugin') {
  process.stdout.write(
    `${process.env.FAKE_CLAUDE_PLUGINS ?? '[{"id":"studio@studio","enabled":true}]'}\n`,
  );
} else {
  await run();
}

function control() {
  const file = process.env.FAKE_CLAUDE_CONTROL;
  if (!file) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function record(fields) {
  const file = process.env.FAKE_CLAUDE_LOG ?? 'design/.studio/fake-claude.jsonl';
  appendFileSync(file, `${JSON.stringify({ pid: process.pid, ...fields })}\n`);
}

async function post(name, body) {
  const { port, token } = JSON.parse(readFileSync('design/.studio/session.json', 'utf8'));
  const result = await fetch(`http://127.0.0.1:${port}/agent/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!result.ok) throw new Error(`${name}: ${result.status} ${await result.text()}`);
  return result.json();
}

async function run() {
  const args = process.argv.slice(2);
  const resume = args.indexOf('--resume');
  const sessionId = resume < 0 ? `studio-test-${process.pid}` : args[resume + 1];
  const { exitBeforeHello } = control();
  if (control().ignoreSigterm) process.on('SIGTERM', () => record({ type: 'sigterm' }));
  record({ type: 'start', args });
  if (control().exitOnStartup) process.exit(1);
  if (control().oversizedStdout) {
    // The apparent session id is the tail of an oversized line and must be ignored.
    process.stdout.write('x'.repeat(8 * 1024 * 1024 + 1));
    process.stdout.write('{"session_id":"oversized-line-tail"}\n');
  }
  process.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId })}\n`);
  if (resume < 0 && exitBeforeHello) {
    process.exitCode = 1;
    return;
  }
  process.stderr.write('fake Claude stderr\n');

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let first = resume < 0 || exitBeforeHello;
  for await (const line of lines) {
    const input = JSON.parse(line);
    const text = input.message?.content?.[0]?.text;
    if (input.type !== 'user' || input.message.role !== 'user' ||
      input.message.content[0].type !== 'text' || typeof text !== 'string') {
      throw new Error('expected a stream-json user message');
    }
    if (first) {
      first = false;
      record({ type: 'prompt', text });
      const { childPidFile } = control();
      if (childPidFile) {
        const child = spawn(
          'sh',
          ['-c', `trap '' TERM; echo $$ > "$1"; exec sleep 300`, 'sh', childPidFile],
          { stdio: 'ignore' },
        );
        child.unref();
      }
      while (control().holdHello) await delay(10);
      record({ type: 'hello', ...(await post('hello', {})) });
      continue;
    }
    const event = JSON.parse(text);
    record({ type: 'event', id: event.id, kind: event.kind, payload: event.payload });
    if (control().exitOnEvent === event.id) process.exit(1);
    while (control().holdEvent === event.id) await delay(10);
    await post('reply', { text: `Received ${event.kind} ${event.id}` });
    if (event.kind === 'message' && event.payload.text === 'ask') {
      await post('ask', { question: 'Choose a direction', options: ['A', 'B'] });
    }
    if (
      event.kind === 'answer' &&
      event.payload.question === 'Choose a direction' &&
      event.payload.answer === 'B'
    ) {
      const { iteration } = await post('plan', {
        level: 'page',
        targets: ['home'],
        reason: 'Draw direction B',
      });
      writeFileSync('design/keep.txt', 'Direction B\n');
      await post('ready', { iteration, summary: 'Draw direction B' });
    }
    await post('ack', { id: event.id });
  }
}
