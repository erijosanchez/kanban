import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 3999;
const RUN = `pista-e2e-${Date.now()}`;
const DB = join(tmpdir(), `${RUN}.db`);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  globalSetup: './tests/e2e/global-setup.js',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: 'node server/index.js',
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    env: { PORT: String(PORT), DB_PATH: DB, NODE_ENV: 'test', COOKIE_SECURE: 'false', LOG_LEVEL: 'warn', LOGIN_MAX_ATTEMPTS: '1000',
      UPLOADS_DIR: join(tmpdir(), `${RUN}-uploads`), BACKUP_DIR: 'off',
    },
  },
});
