import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Tests wipe the database, so they use the emulator and their own project, never the development data.
const TEST_ENV = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIRESTORE_PROJECT_ID: 'avp-test' };

export default defineConfig({
  // SWC emits the decorator metadata NestJS needs.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    env: TEST_ENV,
    // Competing transactions queue behind each other on the emulator, so a race takes seconds.
    testTimeout: 30_000,
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['dotenv/config', 'test/record-queries.ts'],
    // Test files share one database, so they must not run in parallel.
    fileParallelism: false,
  },
});
