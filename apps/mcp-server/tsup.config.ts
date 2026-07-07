import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'es2022',
  // Emit a node shebang so the built `dist/index.js` is directly runnable
  // (`./dist/index.js`) as a stdio MCP server executable.
  banner: { js: '#!/usr/bin/env node' },
});
