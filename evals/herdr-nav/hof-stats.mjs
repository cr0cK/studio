import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const stats = {
  model: null,
  claudeCodeVersion: null,
  turns: null,
  subtype: null,
  isError: null,
  permissionDenials: null,
  durationMs: null,
  costUsd: null,
  exitStatus: process.argv[3] === undefined ? null : Number(process.argv[3]),
  toolCalls: Object.create(null),
  deniedToolResultsHeuristic: 0,
};

const permissionDenial =
  /permission(?:s)?[^.\n]*(?:denied|refused|not granted)|(?:denied|refused)[^.\n]*permission|haven't granted it yet|requires? (?:your )?(?:permission|approval)|not allowed by (?:the )?permission/i;

try {
  const lines = createInterface({ input: createReadStream(process.argv[2]), crlfDelay: Infinity });
  for await (const line of lines) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      // The timeout can cut off the last line of the transcript.
      continue;
    }

    if (event?.type === 'system' && event.subtype === 'init') {
      stats.model = event.model ?? null;
      stats.claudeCodeVersion = event.claude_code_version ?? null;
    }
    if (event?.type === 'result') {
      stats.turns = event.num_turns ?? null;
      stats.subtype = event.subtype ?? null;
      stats.isError = event.is_error ?? null;
      stats.permissionDenials = Array.isArray(event.permission_denials)
        ? event.permission_denials.length
        : null;
      stats.durationMs = event.duration_ms ?? null;
      stats.costUsd = event.total_cost_usd ?? null;
    }

    const blocks = event?.message?.content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (block?.type === 'tool_use' && typeof block.name === 'string') {
        stats.toolCalls[block.name] = (stats.toolCalls[block.name] ?? 0) + 1;
      }
      if (block?.type === 'tool_result' && block.is_error === true) {
        const content = block.content;
        const text = Array.isArray(content)
          ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ')
          : content;
        if (typeof text === 'string' && permissionDenial.test(text)) {
          stats.deniedToolResultsHeuristic += 1;
        }
      }
    }
  }
} catch (error) {
  // Keep the summary available even when the transcript could not be opened or read.
  console.error(error.message);
  process.exitCode = 1;
}

console.log(JSON.stringify(stats, null, 2));
if (
  !process.exitCode &&
  (stats.isError === true || stats.subtype !== 'success' || stats.permissionDenials > 0)
) {
  process.exitCode = 3;
}
