import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

// A fake microphone that grants permission without a prompt.
const fakeMicChromium = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
const fakeMicFirefox = {
  'media.navigator.streams.fake': true,
  'media.navigator.permission.disabled': true,
};

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${String(PORT)}/`,
    trace: 'retain-on-failure',
  },
  // Tests run against the production build, service worker included.
  webServer: {
    command: `pnpm exec vite build && pnpm exec vite preview --port ${String(PORT)} --strictPort`,
    url: `http://localhost:${String(PORT)}/`,
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], launchOptions: { args: fakeMicChromium } },
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], launchOptions: { args: fakeMicChromium } },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: fakeMicFirefox } },
    },
  ],
});
