import { defineConfig } from 'vitest/config';

// Tests target the pure bridge logic (the terrabase engine), not Electron.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
