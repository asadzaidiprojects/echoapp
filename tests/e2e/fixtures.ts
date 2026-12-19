import { test as base, expect, type CDPSession, type Page } from '@playwright/test';

export { expect };

/** Tests tagged with this may log errors on purpose (e.g. a refused microphone). */
export const EXPECTS_CONSOLE_ERRORS = '@console-errors';

interface Fixtures {
  echo: EchoPage;
}

export const test = base.extend<Fixtures & { failOnConsoleErrors: undefined }>({
  // Any console error or uncaught exception fails the test.
  failOnConsoleErrors: [
    async ({ page }, use, testInfo) => {
      const errors: string[] = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      page.on('pageerror', (err) => errors.push(err.message));
      await use(undefined);
      if (!testInfo.tags.includes(EXPECTS_CONSOLE_ERRORS)) expect(errors).toEqual([]);
    },
    { auto: true },
  ],
  echo: async ({ page }, use) => {
    await page.goto('./');
    await use(new EchoPage(page));
  },
});

/** Drives the app the way a person would: holding and tapping the big button. */
export class EchoPage {
  readonly button;
  readonly status;
  readonly save;
  readonly share;
  readonly echoToggle;
  readonly list;
  private cdp: CDPSession | null = null;

  constructor(readonly page: Page) {
    this.button = page.locator('#btn');
    this.status = page.locator('#status');
    this.save = page.getByRole('button', { name: /^Save/ });
    this.share = page.locator('#share');
    this.echoToggle = page.getByRole('button', { name: /^Echo/ });
    this.list = page.locator('#list');
  }

  async expectState(state: 'idle' | 'waiting' | 'recording' | 'playing'): Promise<void> {
    await expect(this.page.locator('body')).toHaveClass(state);
  }

  private async centre(): Promise<{ x: number; y: number }> {
    const box = await this.button.boundingBox();
    if (!box) throw new Error('Button is not visible');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  /** Puts a finger (or the mouse) down on the button. */
  async press(): Promise<void> {
    const { x, y } = await this.centre();
    if (this.isTouch()) {
      await this.touch('touchStart', [{ x, y }]);
    } else {
      await this.page.mouse.move(x, y);
      await this.page.mouse.down();
    }
  }

  async release(): Promise<void> {
    if (this.isTouch()) await this.touch('touchEnd', []);
    else await this.page.mouse.up();
  }

  async tap(): Promise<void> {
    await this.press();
    await this.release();
  }

  /** Holds until recording has started, keeps holding for `ms`, then lets go. */
  async record(ms: number): Promise<void> {
    await this.press();
    await this.expectState('recording');
    await this.page.waitForTimeout(ms);
    await this.release();
  }

  private isTouch(): boolean {
    return test.info().project.name === 'mobile';
  }

  // Playwright's touchscreen only taps, so holds go through the DevTools
  // protocol. A touch has to start and end in the same session.
  private async touch(type: 'touchStart' | 'touchEnd', touchPoints: { x: number; y: number }[]): Promise<void> {
    this.cdp ??= await this.page.context().newCDPSession(this.page);
    await this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  }
}
