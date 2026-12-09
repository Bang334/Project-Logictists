import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/hub',
  timeout: 60000,
  workers: 1,
  globalSetup: './tests/hub/build-fixture.ts',
  use: { baseURL: 'https://hub-ui.test', channel: 'chrome', headless: true, actionTimeout: 10000, viewport: { width: 1280, height: 900 }, screenshot: 'only-on-failure' },
});
