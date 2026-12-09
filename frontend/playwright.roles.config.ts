import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests', testMatch: 'three-roles.spec.ts', workers: 1, timeout: 60000,
  outputDir: 'test-results/three-roles',
  use: { timezoneId: 'Asia/Ho_Chi_Minh', baseURL: 'http://127.0.0.1:5182', viewport: { width: 1440, height: 1000 }, screenshot: 'only-on-failure', trace: 'off' },
  webServer: {
    command: 'node tests/start-web-role-demo.cjs',
    cwd: '../backend',
    url: 'http://127.0.0.1:5182',
    reuseExistingServer: true,
  },
});
