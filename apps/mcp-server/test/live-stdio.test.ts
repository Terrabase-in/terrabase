import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { TOOL_NAMES } from '../src/server.js';

// End-to-end over a REAL stdio subprocess. Requires the built `dist/index.js`,
// so it auto-skips when the app has not been built (e.g. `pnpm test` before
// `pnpm build`). No DB/Ollama needed: the default stdio environment omits
// TERRABASE_* / OLLAMA_*, so the server starts offline and still lists tools.
const distPath = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const hasBuild = existsSync(distPath);

describe.skipIf(!hasBuild)('live stdio server', () => {
  it('completes the handshake and lists all five tools', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [distPath] });
    const client = new Client({ name: 'live-test', version: '0.0.0' });
    await client.connect(transport);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([...TOOL_NAMES].sort());
    } finally {
      await client.close();
    }
  });
});
