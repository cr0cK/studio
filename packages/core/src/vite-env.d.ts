// The part of Vite's `import.meta.glob` the tests use, to read the demo model without a Node API.
interface ImportMeta {
  glob(
    pattern: string,
    options: { query: '?raw' | '?inline'; import: 'default'; eager: true },
  ): Record<string, string>;
}
