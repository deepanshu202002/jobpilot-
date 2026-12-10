export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserLocatorLike {
  count(): Promise<number>;
  first(): BrowserLocatorLike;
  nth(index: number): BrowserLocatorLike;
  isVisible(): Promise<boolean>;
  boundingBox(): Promise<BoundingBox | null>;
  scrollIntoViewIfNeeded?(options?: { timeout?: number }): Promise<void>;
  click(options?: { timeout?: number }): Promise<void>;
  innerText(): Promise<string>;
}

export interface BrowserResponseLike {
  status(): number;
}

/**
 * Minimal structural interface matching Playwright's `Page`,
 * keeping @jobpilot/sources decoupled from binary playwright installation while passing real Pages cleanly.
 */
export interface BrowserPageLike {
  url(): string;
  goto(
    url: string,
    options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number },
  ): Promise<BrowserResponseLike | null>;
  waitForTimeout(timeoutMs: number): Promise<void>;
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>;
  waitForLoadState?(
    state?: 'load' | 'domcontentloaded' | 'networkidle',
    options?: { timeout?: number },
  ): Promise<void>;
  locator(selector: string): BrowserLocatorLike;
  evaluate<R, Arg = unknown>(pageFunction: (arg: Arg) => R, arg: Arg): Promise<R>;
  evaluate<R>(pageFunction: () => R): Promise<R>;
  screenshot?(options: { path: string; fullPage?: boolean }): Promise<Buffer | void>;
  mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
    click(x: number, y: number): Promise<void>;
  };
}
