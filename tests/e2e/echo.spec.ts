import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { EXPECTS_CONSOLE_ERRORS, EchoPage, expect, test } from './fixtures';

// Recordings are timed by the audio clock. With no sound card, headless
// browsers run it slower than real time (Firefox at about 75%), so durations
// here are checked loosely. On a phone the clock is the speaker hardware.

/** "1:05" -> 65 */
function seconds(duration: string): number {
  const [m = 'NaN', s = 'NaN'] = duration.split(':');
  return Number(m) * 60 + Number(s);
}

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

test('explains a microphone that sends no sound', { tag: EXPECTS_CONSOLE_ERRORS }, async ({ page }) => {
  await page.addInitScript(() => {
    // As if no sound ever reaches the recorder: its start command is dropped.
    const post = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'postMessage')?.value as (
      this: MessagePort,
      ...args: unknown[]
    ) => void;
    Object.defineProperty(MessagePort.prototype, 'postMessage', {
      value(this: MessagePort, ...args: unknown[]) {
        if (args[0] !== 'start') post.apply(this, args);
      },
    });
  });
  await page.goto('./');
  const echo = new EchoPage(page);
  await echo.press(); // keep holding: it waits for sound before it shows as recording
  await expect(echo.status).toContainText("isn't sending any sound", { timeout: 6000 });
  await echo.expectState('idle');
  await echo.release();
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
    await echo.record(400);
    await echo.save.click();
    await echo.expectState('idle');
    await echo.record(3500);
    await echo.save.click();
    await expect(page.getByRole('button', { name: /^Play / })).toHaveCount(2);
    // The second, longer one comes first.
    const [newer, older] = (await page.locator('#list .dur').allTextContents()).map(seconds);
    expect(newer).toBeGreaterThan(older ?? Number.POSITIVE_INFINITY);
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

test.describe('sharing', () => {
  test('shares the recording as a WAV file through the share sheet', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { shared: { name: string; type: string; header: string; size: number }[] };
      w.shared = [];
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', {
        value: async (data: ShareData) => {
          for (const file of data.files ?? []) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            w.shared.push({
              name: file.name,
              type: file.type,
              header: String.fromCharCode(...bytes.slice(0, 4), ...bytes.slice(8, 12)),
              size: file.size,
            });
          }
        },
      });
    });
    await page.goto('./');
    const echo = new EchoPage(page);
    await expect(echo.share).toBeDisabled();
    await echo.record(1000);
    await echo.expectState('playing');
    await expect(echo.share).toHaveText('Share');
    await echo.share.click();
    type Shared = { name: string; type: string; header: string; size: number }[];
    const sharedFiles = () => page.evaluate(() => (window as unknown as { shared: Shared }).shared);
    await expect.poll(sharedFiles).toHaveLength(1);
    const shared = await sharedFiles();
    expect(shared).toHaveLength(1);
    expect(shared[0]?.name).toMatch(/^Echo \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.wav$/);
    expect(shared[0]?.type).toBe('audio/wav');
    expect(shared[0]?.header).toBe('RIFFWAVE');
    expect(shared[0]?.size).toBeGreaterThan(44 + 10_000); // a header plus real audio
  });

  test('shares a saved recording after tapping it', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { sharedNames: string[] };
      w.sharedNames = [];
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', {
        value: (data: ShareData) => {
          w.sharedNames.push(...(data.files ?? []).map((f) => f.name));
          return Promise.resolve();
        },
      });
    });
    await page.goto('./');
    const echo = new EchoPage(page);
    await echo.record(800);
    await echo.save.click();
    await expect(echo.save).toHaveText('Saved ✓');
    await page.reload();
    await expect(echo.share).toBeDisabled();
    await page.getByRole('button', { name: /^Play / }).click();
    await echo.share.click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { sharedNames: string[] }).sharedNames))
      .toEqual([expect.stringMatching(/\.wav$/)]);
  });

  test('closing the share sheet is not an error', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', {
        value: () => Promise.reject(new DOMException('cancelled', 'AbortError')),
      });
    });
    await page.goto('./');
    const echo = new EchoPage(page);
    await echo.record(800);
    await echo.share.click();
    await expect(echo.status).not.toContainText("Couldn't share");
  });

  test('downloads the file where sharing files is not supported', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', { value: undefined });
    });
    await page.goto('./');
    const echo = new EchoPage(page);
    await echo.record(800);
    await expect(echo.share).toHaveText('Download');
    const [download] = await Promise.all([page.waitForEvent('download'), echo.share.click()]);
    expect(download.suggestedFilename()).toMatch(/^Echo .+\.wav$/);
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
    // Count the delay nodes the app creates, in live or offline contexts.
    await page.addInitScript(() => {
      const w = window as unknown as { delays: number };
      w.delays = 0;
      // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with apply() below
      const original = BaseAudioContext.prototype.createDelay;
      BaseAudioContext.prototype.createDelay = function (this: BaseAudioContext, ...args) {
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

test.describe('sound quality', () => {
  test('asks for the raw microphone, with all phone voice processing off', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { constraints: MediaStreamConstraints[] };
      w.constraints = [];
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (constraints?: MediaStreamConstraints) => {
        w.constraints.push(constraints ?? {});
        return original(constraints);
      };
    });
    await page.goto('./');
    const echo = new EchoPage(page);
    await echo.tap();
    await expect(echo.status).toContainText('Microphone ready');
    const [constraints] = await page.evaluate(
      () => (window as unknown as { constraints: MediaStreamConstraints[] }).constraints,
    );
    expect(constraints?.audio).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
  });

  test('plays and shares at a consistent level, 1 dB below the maximum', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { peaks: number[] };
      w.peaks = [];
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', {
        value: async (data: ShareData) => {
          for (const file of data.files ?? []) {
            const pcm = new Int16Array((await file.arrayBuffer()).slice(44));
            w.peaks.push(pcm.reduce((max, v) => Math.max(max, Math.abs(v)), 0) / 0x7fff);
          }
        },
      });
    });
    await page.goto('./');
    const echo = new EchoPage(page);
    const peaks = () => page.evaluate(() => (window as unknown as { peaks: number[] }).peaks);

    await echo.record(1200);
    await echo.save.click();
    await expect(echo.save).toHaveText('Saved ✓');
    await echo.share.click();
    await echo.echoToggle.click(); // the echo adds to the peaks, and is levelled too
    await echo.share.click();
    await expect.poll(peaks).toHaveLength(2);

    // The recording as captured (saved untouched), and the level it should be brought to:
    // -1 dB, unless that needs more than the 18 dB maximum boost.
    const capturedPeak = await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const open = indexedDB.open('echo');
          open.onerror = () => {
            reject(new Error('open failed'));
          };
          open.onsuccess = () => {
            const get = open.result.transaction('recordings').objectStore('recordings').getAll();
            get.onsuccess = () => {
              const [rec] = get.result as { pcm: ArrayBuffer }[];
              const pcm = new Int16Array(rec?.pcm ?? new ArrayBuffer(0));
              resolve(pcm.reduce((max, v) => Math.max(max, Math.abs(v)), 0) / 0x7fff);
            };
          };
        }),
    );
    const dB = (v: number) => 20 * Math.log10(v);
    const [dry = 0, withEcho = 0] = await peaks();
    expect(dB(dry)).toBeCloseTo(Math.min(-1, dB(capturedPeak) + 18), 1);
    expect(dB(withEcho)).toBeLessThanOrEqual(-0.95); // never louder than the target
  });
});

test.describe('echo in saved and shared recordings', () => {
  /** Counts delay nodes (one per echo render) and captures shared files. */
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { delays: number; shared: { seconds: number }[] };
      w.delays = 0;
      w.shared = [];
      // eslint-disable-next-line @typescript-eslint/unbound-method -- re-bound with apply() below
      const original = BaseAudioContext.prototype.createDelay;
      BaseAudioContext.prototype.createDelay = function (this: BaseAudioContext, ...args) {
        w.delays++;
        return original.apply(this, args);
      };
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', {
        value: async (data: ShareData) => {
          for (const file of data.files ?? []) {
            const view = new DataView(await file.arrayBuffer());
            const sampleRate = view.getUint32(24, true);
            w.shared.push({ seconds: view.getUint32(40, true) / 2 / sampleRate });
          }
        },
      });
    });
  });

  const delays = (page: Page) => page.evaluate(() => (window as unknown as { delays: number }).delays);
  const shared = (page: Page) =>
    page.evaluate(() => (window as unknown as { shared: { seconds: number }[] }).shared.map((f) => f.seconds));
  const savedEcho = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<boolean[]>((resolve, reject) => {
          const open = indexedDB.open('echo');
          open.onerror = () => {
            reject(new Error('open failed'));
          };
          open.onsuccess = () => {
            const get = open.result.transaction('recordings').objectStore('recordings').getAll();
            get.onsuccess = () => {
              resolve((get.result as { echo?: boolean }[]).map((r) => r.echo === true));
            };
          };
        }),
    );

  test('a recording saved with echo keeps it, and plays with it once', async ({ page }) => {
    await page.goto('./');
    const echo = new EchoPage(page);
    await echo.echoToggle.click();
    await echo.record(800);
    await echo.save.click();
    await expect(echo.save).toHaveText('Saved ✓');
    await expect(page.locator('#list .tag')).toHaveText('Echo');
    expect(await savedEcho(page)).toEqual([true]);

    await page.reload();
    await page.getByRole('button', { name: /^Play / }).click();
    await echo.expectState('playing');
    await expect(echo.echoToggle).toHaveText('Echo: On');
    expect(await delays(page)).toBe(1); // one echo, not one on top of another
  });

  test('switching echo while a saved recording is loaded changes that recording', async ({ page }) => {
    await page.goto('./');
    const echo = new EchoPage(page);
    await echo.record(800);
    await echo.save.click();
    await expect(echo.save).toHaveText('Saved ✓');
    await expect(page.locator('#list .tag')).toHaveCount(0);

    await echo.echoToggle.click();
    await expect(page.locator('#list .tag')).toHaveText('Echo');
    expect(await savedEcho(page)).toEqual([true]);
    await page.reload();
    await expect(page.locator('#list .tag')).toHaveText('Echo');
  });

  test('a shared recording includes the echo, fading out after the voice', async ({ page }) => {
    await page.goto('./');
    const echo = new EchoPage(page);
    await echo.record(800);
    await echo.expectState('idle');
    await echo.share.click();
    await expect.poll(() => shared(page)).toHaveLength(1);

    await echo.echoToggle.click();
    await echo.share.click();
    await expect.poll(() => shared(page)).toHaveLength(2);
    const [dry = 0, wet = 0] = await shared(page);
    expect(wet - dry).toBeCloseTo(2.8, 1); // the echo's tail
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
