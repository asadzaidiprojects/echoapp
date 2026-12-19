import AxeBuilder from '@axe-core/playwright';
import { EXPECTS_CONSOLE_ERRORS, EchoPage, expect, test } from './fixtures';

// Recordings are timed by the audio clock. With no sound card, headless
// browsers run it slower than real time (Firefox at about 75%), so durations
// here are checked loosely. On a phone the clock is the speaker hardware.

test.describe('recording', () => {
  test('hold records, and letting go plays it straight back', async ({ echo }) => {
    await expect(echo.button).toHaveText('Hold');
    await echo.record(1200);
    await echo.expectState('playing');
    await expect(echo.status).toContainText(/Playing\s+0:0\d/);
    await echo.expectState('idle');
    await expect(echo.status).toContainText(/Last recording\s+0:0\d/);
  });

  test('the recording holds the audio from the microphone', async ({ echo, page }) => {
    await echo.record(1500);
    await echo.save.click();
    await expect(echo.save).toHaveText('Saved ✓');
    const saved = await page.evaluate(
      () =>
        new Promise<{ seconds: number; peak: number }>((resolve, reject) => {
          const open = indexedDB.open('echo');
          open.onerror = () => {
            reject(new Error('open failed'));
          };
          open.onsuccess = () => {
            const get = open.result.transaction('recordings').objectStore('recordings').getAll();
            get.onsuccess = () => {
              const [rec] = get.result as { pcm: ArrayBuffer; sampleRate: number }[];
              if (!rec) {
                reject(new Error('nothing saved'));
                return;
              }
              const pcm = new Int16Array(rec.pcm);
              resolve({
                seconds: pcm.length / rec.sampleRate,
                peak: pcm.reduce((max, v) => Math.max(max, Math.abs(v)), 0),
              });
            };
          };
        }),
    );
    expect(saved.seconds).toBeGreaterThan(0.5);
    expect(saved.seconds).toBeLessThan(2.5); // never longer than the hold, plus slack
    expect(saved.peak).toBeGreaterThan(100); // not silence
  });

  test('a tap replays the last recording, and a tap while playing stops it', async ({ echo }) => {
    await echo.record(2000);
    await echo.expectState('idle');
    await echo.tap();
    await echo.expectState('playing');
    await echo.tap();
    await echo.expectState('idle');
    await expect(echo.status).toContainText(/Last recording\s+0:0\d/);
  });

  test('the first tap opens the microphone, and a tap with nothing recorded explains what to do', async ({ echo }) => {
    await echo.tap();
    await expect(echo.status).toContainText('Microphone ready');
    await echo.tap();
    await expect(echo.status).toContainText('Keep holding the button');
    await echo.expectState('idle');
  });

  test('going to the background mid-recording throws it away', async ({ echo, page }) => {
    await echo.press();
    await echo.expectState('recording');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await echo.expectState('idle');
    await expect(echo.status).toContainText('Hold the button and speak');
    await echo.release();
    await expect(echo.save).toBeDisabled();
  });

  test('the space bar works like the button', async ({ echo, page }) => {
    test.skip(test.info().project.name === 'mobile', 'no keyboard on a phone');
    await page.keyboard.down('Space');
    await echo.expectState('recording');
    await page.waitForTimeout(800);
    await page.keyboard.up('Space');
    await echo.expectState('playing');
  });
});

test.describe('microphone errors', () => {
  test('explains a refused microphone', { tag: EXPECTS_CONSOLE_ERRORS }, async ({ page }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    });
    await page.goto('./');
    await page.locator('#btn').click();
    await expect(page.locator('#status')).toContainText('Echo needs the microphone');
    await expect(page.locator('body')).toHaveClass('idle');
  });

  test('explains a microphone busy in another app', { tag: EXPECTS_CONSOLE_ERRORS }, async ({ page }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('busy', 'NotReadableError'));
    });
    await page.goto('./');
    await page.locator('#btn').click();
    await expect(page.locator('#status')).toContainText('busy in another app');
  });
});

test('explains when sound cannot start, instead of hanging', { tag: EXPECTS_CONSOLE_ERRORS }, async ({ page }) => {
  await page.addInitScript(() => {
    AudioContext.prototype.resume = () => new Promise<void>(() => undefined);
    Object.defineProperty(AudioContext.prototype, 'state', { get: () => 'suspended' });
  });
  await page.goto('./');
  await page.locator('#btn').click();
  await expect(page.locator('#status')).toContainText("Sound couldn't start", { timeout: 6000 });
  await expect(page.locator('body')).toHaveClass('idle');
});

test.describe('saved recordings', () => {
  test('a saved recording is still there after reopening the app, and plays', async ({ echo, page }) => {
    await expect(echo.list).toContainText('No saved recordings yet');
    await expect(echo.save).toBeDisabled();
    await echo.record(1000);
    await echo.save.click();
    await expect(echo.save).toHaveText('Saved ✓');
    await expect(echo.save).toBeDisabled();

    await page.reload();
    const item = page.getByRole('button', { name: /^Play / });
    await expect(item).toHaveCount(1);
    await expect(item).toContainText(/0:0\d/);
    await item.click();
    await echo.expectState('playing');
    await expect(page.locator('#list li.current')).toHaveCount(1);
    await expect(echo.save).toHaveText('Saved ✓');
  });

  test('lists the newest first', async ({ echo, page }) => {
    await echo.record(800);
    await echo.save.click();
    await echo.expectState('idle');
    await echo.record(2600);
    await echo.save.click();
    await expect(page.getByRole('button', { name: /^Play / })).toHaveCount(2);
    const durations = await page.locator('#list .dur').allTextContents();
    expect(durations[0]).not.toBe('0:00'); // the longer, newer one is first
    expect(durations[1]).toBe('0:00');
  });

  test('deleting takes two taps', async ({ echo, page }) => {
    await echo.record(800);
    await echo.save.click();
    const del = page.getByRole('button', { name: /^Delete / });
    await del.click();
    await expect(del).toHaveText('Delete?');
    await expect(page.getByRole('button', { name: /^Play / })).toHaveCount(1);
    await del.click();
    await expect(echo.list).toContainText('No saved recordings yet');
    // Still loaded, so it can be saved again if that was a mistake.
    await expect(echo.save).toBeEnabled();

    await page.reload();
    await expect(echo.list).toContainText('No saved recordings yet');
  });

  test('a delete not confirmed within three seconds is cancelled', async ({ echo, page }) => {
    await echo.record(800);
    await echo.save.click();
    const del = page.getByRole('button', { name: /^Delete / });
    await del.click();
    await expect(del).toHaveText('Delete?');
    await expect(del).toHaveText('✕', { timeout: 5000 });
  });
});

test.describe('echo effect', () => {
  test('is off by default, and the setting is remembered', async ({ echo, page }) => {
    await expect(echo.echoToggle).toHaveText('Echo: Off');
    await expect(echo.echoToggle).toHaveAttribute('aria-pressed', 'false');
    await echo.echoToggle.click();
    await expect(echo.echoToggle).toHaveText('Echo: On');
    await expect(echo.echoToggle).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(echo.echoToggle).toHaveText('Echo: On');
  });

  test('adds a feedback delay to playback only when on', async ({ page }) => {
    // Count the delay nodes the app creates.
    await page.addInitScript(() => {
      const w = window as unknown as { delays: number };
      w.delays = 0;
      // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with apply() below
      const original = AudioContext.prototype.createDelay;
      AudioContext.prototype.createDelay = function (this: AudioContext, ...args) {
        w.delays++;
        return original.apply(this, args);
      };
    });
    await page.goto('./');
    const echo = new EchoPage(page);
    const delays = () => page.evaluate(() => (window as unknown as { delays: number }).delays);

    await echo.record(800);
    await echo.expectState('playing');
    expect(await delays()).toBe(0);

    await echo.echoToggle.click();
    await echo.expectState('playing'); // restarted with the echo
    expect(await delays()).toBe(1);
  });
});

test.describe('app', () => {
  test('works offline once opened', async ({ page, context, browserName }) => {
    test.skip(browserName === 'firefox', 'Playwright cannot take Firefox offline with a service worker');
    await page.goto('./');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#btn')).toHaveText('Hold');
    await expect(page.locator('#list')).toContainText('No saved recordings yet');
  });

  test('is installable', async ({ page }) => {
    await page.goto('./');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBeTruthy();
    const res = await page.request.get(new URL(href ?? '', page.url()).toString());
    expect(res.ok()).toBe(true);
    const manifest = (await res.json()) as { name: string; display: string; icons: { sizes: string }[] };
    expect(manifest.name).toBe('Echo');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  });

  test('has a strict Content Security Policy', async ({ page }) => {
    await page.goto('./');
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe');
  });

  test('has no accessibility violations', async ({ echo, page }) => {
    await echo.record(800);
    await echo.save.click();
    await expect(echo.save).toHaveText('Saved ✓');
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(results.violations).toEqual([]);
  });
});
