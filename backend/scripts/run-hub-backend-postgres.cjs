const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');

const value = process.env.HUB_BACKEND_TEST_DATABASE_URL;
let target;
try { target = value && new URL(value); } catch { /* Report configuration without exposing credentials. */ }
if (!target || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
  || !target.pathname.endsWith('_test') || value === process.env.DATABASE_URL) {
  console.error('Set HUB_BACKEND_TEST_DATABASE_URL to a separate disposable localhost *_test database with the reviewed migrations applied.');
  process.exit(1);
}
const result = spawnSync(process.execPath, [resolve(__dirname, '../node_modules/jest/bin/jest.js'), '--runInBand', '--runTestsByPath', 'test/hub/hub-commands.postgres.spec.ts'], {
  cwd: resolve(__dirname, '..'), stdio: 'inherit', env: process.env,
});
process.exit(result.status ?? 1);
