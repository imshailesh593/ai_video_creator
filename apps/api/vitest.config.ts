import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Tests wipe tables, so they get their own database, never the development one.
const TEST_DATABASE_URL = 'postgresql://avp:avp_local_only@127.0.0.1:5433/avp_test';

export default defineConfig({
  // SWC emits the decorator metadata NestJS needs.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    env: { DATABASE_URL: TEST_DATABASE_URL, ADMIN_2FA: 'on' }, // whatever .env says
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['dotenv/config'],
    // Test files share one database, so they must not run in parallel.
    fileParallelism: false,
  },
});
