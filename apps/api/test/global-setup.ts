import { execSync } from 'node:child_process';

/** Creates the test database if needed and applies all migrations. */
export default function setup() {
  execSync('npx prisma migrate deploy', {
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: 'postgresql://avp:avp_local_only@127.0.0.1:5433/avp_test' },
  });
}
