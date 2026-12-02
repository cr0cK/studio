import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Io } from './commands.js';
import { findDesignRoot, inGitRepository, workTreeTop } from './design-dir.js';
import { readDecisions } from './sdp-decisions.js';
import { SdpError } from './sdp-error.js';
import { exportFeature } from './sdp-export.js';
import { openFeature } from './sdp-open.js';
import {
  decisionsInput,
  decisionsOutput,
  errorSchema,
  exportInput,
  exportOutput,
  openInput,
  openOutput,
  statusInput,
  statusOutput,
} from './sdp-schemas.js';
import { featureStatus } from './sdp-status.js';

function defineTool<I extends z.ZodType>(
  name: string,
  description: string,
  input: I,
  output: z.ZodType<Record<string, unknown>>,
  handle: (
    root: string,
    input: z.output<I>,
    io: Io,
    signal: AbortSignal,
  ) => unknown | Promise<unknown>,
  progressMessage?: string,
) {
  const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { target: 'draft-7' });
  const tool: Tool = {
    name,
    description,
    inputSchema: { ...jsonSchema(input), type: 'object' } as Tool['inputSchema'],
    outputSchema: { type: 'object', anyOf: [jsonSchema(output), jsonSchema(errorSchema)] },
  };
  return {
    tool,
    progressMessage,
    async call(root: string | undefined, args: unknown, io: Io, signal: AbortSignal) {
      if (!root) throw new SdpError('studio-failed', 'not a git repository');
      const parsed = input.safeParse(args);
      if (!parsed.success) throw new SdpError('invalid-input', z.prettifyError(parsed.error));
      signal.throwIfAborted();
      return output.parse(await handle(root, parsed.data, io, signal));
    },
  };
}

const tools = [
  defineTool(
    'open',
    'Open a feature in the studio',
    openInput,
    openOutput,
    openFeature,
    'Opening the feature',
  ),
  defineTool(
    'status',
    'Read the design status of a feature',
    statusInput,
    statusOutput,
    featureStatus,
  ),
  defineTool('decisions', 'Read design decisions', decisionsInput, decisionsOutput, (root, input) =>
    readDecisions(root, input),
  ),
  defineTool(
    'export',
    'Export a feature from HEAD',
    exportInput,
    exportOutput,
    exportFeature,
    'Exporting the feature',
  ),
];

const payload = (obj: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(obj) }],
  structuredContent: obj,
});

export function createSdpMcp(io: Io, { progressIntervalMs = 5000 } = {}): Server {
  const root = inGitRepository(io.cwd)
    ? (findDesignRoot(io.cwd) ?? workTreeTop(io.cwd))
    : undefined;
  const server = new Server(
    { name: 'studio-sdp', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
  let mutations = Promise.resolve();
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ tool }) => tool),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args, _meta } = request.params;
    const selected = tools.find(({ tool }) => tool.name === name);
    if (!selected) throw new McpError(ErrorCode.InvalidParams, `unknown tool ${name}`);

    const token = _meta?.progressToken;
    const message = selected.progressMessage;
    let progress = 0;
    const timer =
      token === undefined || message === undefined
        ? undefined
        : setInterval(() => {
            void extra
              .sendNotification({
                method: 'notifications/progress',
                params: { progressToken: token, progress: ++progress, message },
              })
              .catch(() => undefined);
          }, progressIntervalMs).unref();
    try {
      const call = () => selected.call(root, args ?? {}, io, extra.signal);
      const pending = message === undefined ? call() : mutations.then(call);
      if (message !== undefined)
        mutations = pending.then(
          () => undefined,
          () => undefined,
        );
      return payload(await pending);
    } catch (error) {
      const obj =
        error instanceof SdpError
          ? { code: error.code, message: error.message, findings: error.findings }
          : {
              code: 'studio-failed',
              message: error instanceof Error ? error.message : String(error),
            };
      const { findings, ...parsed } = errorSchema.parse(obj);
      return {
        ...payload(findings === undefined ? parsed : { ...parsed, findings }),
        isError: true,
      };
    } finally {
      clearInterval(timer);
    }
  });
  return server;
}

export async function runSdpMcp(io: Io): Promise<number> {
  const stdin = io.stdin ?? process.stdin;
  const server = createSdpMcp(io);
  let stop!: () => void;
  const closed = new Promise<void>((resolve) => {
    stop = resolve;
  });
  stdin.once('end', stop);
  stdin.once('close', stop);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  server.onclose = stop;
  try {
    await server.connect(new StdioServerTransport(stdin, io.stdoutStream ?? process.stdout));
    if (!stdin.readableEnded && !stdin.destroyed) await closed;
  } finally {
    await server.close().catch(() => undefined);
    stdin.off('end', stop);
    stdin.off('close', stop);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  return 0;
}
