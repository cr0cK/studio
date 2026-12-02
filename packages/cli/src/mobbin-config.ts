import { join } from 'node:path';

export interface ClaudeConfigPaths {
  home: string;
  configDir?: string | undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function mobbin(config: unknown): Record<string, unknown> | undefined {
  const entry = record(record(record(config)?.mcpServers)?.mobbin);
  if (!entry) return undefined;
  const { type, url, command } = entry;
  if ((type === 'http' || type === 'sse') && typeof url === 'string') return entry;
  if ((type === undefined || type === 'stdio') && typeof command === 'string') return entry;
  return undefined;
}

/** Use Claude's local then user scope. Repository MCP files require Claude's project approval. */
export function readMobbinConfig(
  root: string,
  { home, configDir }: ClaudeConfigPaths,
  readFile: (path: string) => string,
): Record<string, unknown> | undefined {
  const readConfig = (path: string): Record<string, unknown> | undefined => {
    try {
      return record(JSON.parse(readFile(path)));
    } catch {
      return undefined;
    }
  };
  const global = readConfig(join(configDir ?? home, '.claude.json'));
  return mobbin(record(global?.projects)?.[root]) ?? mobbin(global);
}
