// Built-in headless Playwright capture engine.
// Launches one shared headless Chromium lazily, uses an isolated BrowserContext per capture
// so cookies, localStorage, colorScheme, and viewports never collide between screens,
// and maps Liveboard's Playwright-aligned locators/steps 1:1.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Locator as PwLocator, type Page } from "playwright";
import { readPngDimensions } from "@liveboard/core/store";
import type { CaptureSpec, CaptureStep, Locator } from "@liveboard/core";

/** Resolve a working headless Chromium binary: explicit env -> Playwright default -> cached ms-playwright shell. */
export function resolveChromiumExecutable(explicit?: string): string | undefined {
  const fromEnv = explicit ?? process.env.LIVEBOARD_CHROMIUM_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && existsSync(defaultPath)) return defaultPath;
  } catch {
    // ignore
  }
  const cacheDirs = [
    join(homedir(), "Library/Caches/ms-playwright"),
    join(homedir(), ".cache/ms-playwright"),
  ];
  for (const cacheDir of cacheDirs) {
    if (!existsSync(cacheDir)) continue;
    const dirs = readdirSync(cacheDir)
      .filter((d) => d.startsWith("chromium_headless_shell-"))
      .sort()
      .reverse();
    for (const dir of dirs) {
      for (const sub of [
        "chrome-headless-shell-mac-arm64/chrome-headless-shell",
        "chrome-headless-shell-mac-x64/chrome-headless-shell",
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-linux/headless_shell",
      ]) {
        const candidate = join(cacheDir, dir, sub);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

export interface CaptureResult {
  readonly buffer: Buffer;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly width: number;
  readonly height: number;
  readonly finalUrl: string;
  readonly pageTitle: string;
}

const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const;
const DEFAULT_SCALE = 2;
const STEP_TIMEOUT_MS = 10_000;
const NAV_TIMEOUT_MS = 30_000;

function resolvePwLocator(page: Page, locator: Locator): PwLocator {
  let target: PwLocator;
  switch (locator.kind) {
    case "role":
      target = page.getByRole(
        locator.role as Parameters<Page["getByRole"]>[0],
        locator.name !== undefined ? { name: locator.name } : undefined,
      );
      break;
    case "label":
      target = page.getByLabel(locator.value);
      break;
    case "text":
      target = page.getByText(locator.value);
      break;
    case "testid":
      target = page.getByTestId(locator.value);
      break;
    case "css":
      target = page.locator(locator.value);
      break;
  }
  return locator.nth !== undefined ? target.nth(Math.max(0, locator.nth - 1)) : target;
}

async function runStep(page: Page, step: CaptureStep, index: number, total: number): Promise<void> {
  try {
    switch (step.kind) {
      case "go":
        await page.goto(step.url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
        break;
      case "click":
        await resolvePwLocator(page, step.locator).click({ timeout: STEP_TIMEOUT_MS });
        break;
      case "hover":
        await resolvePwLocator(page, step.locator).hover({ timeout: STEP_TIMEOUT_MS });
        break;
      case "fill":
        await resolvePwLocator(page, step.locator).fill(step.text, { timeout: STEP_TIMEOUT_MS });
        break;
      case "press":
        await page.keyboard.press(step.keys);
        break;
      case "wait": {
        const loc = resolvePwLocator(page, step.locator);
        const cond = step.condition;
        if (cond?.gone) {
          await loc.waitFor({ state: "hidden", timeout: STEP_TIMEOUT_MS });
          break;
        }
        await loc.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
        if (cond?.selected !== undefined) {
          const want = cond.selected;
          await page.waitForFunction(
            ([el, expected]) => {
              if (!el) return false;
              const sel =
                el.getAttribute("aria-selected") === "true" ||
                el.getAttribute("aria-current") === "page";
              return sel === expected;
            },
            [await loc.elementHandle({ timeout: STEP_TIMEOUT_MS }), want] as const,
            { timeout: STEP_TIMEOUT_MS },
          );
        }
        if (cond?.checked !== undefined) {
          const want = cond.checked;
          await page.waitForFunction(
            ([el, expected]) => {
              if (!el) return false;
              const checked =
                (el as HTMLInputElement).checked === true ||
                el.getAttribute("aria-checked") === "true" ||
                el.getAttribute("aria-pressed") === "true";
              return checked === expected;
            },
            [await loc.elementHandle({ timeout: STEP_TIMEOUT_MS }), want] as const,
            { timeout: STEP_TIMEOUT_MS },
          );
        }
        if (cond?.expanded !== undefined) {
          const want = cond.expanded;
          await page.waitForFunction(
            ([el, expected]) => {
              if (!el) return false;
              const exp =
                el.getAttribute("aria-expanded") === "true" ||
                (el.tagName === "DETAILS" && el.hasAttribute("open"));
              return exp === expected;
            },
            [await loc.elementHandle({ timeout: STEP_TIMEOUT_MS }), want] as const,
            { timeout: STEP_TIMEOUT_MS },
          );
        }
        break;
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Capture step ${index + 1}/${total} (${step.kind}) failed: ${reason}`);
  }
}

async function waitForPaint(page: Page, settleMs: number): Promise<void> {
  await page.evaluate(
    () =>
      document.fonts.ready.then(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      ),
  );
  if (settleMs > 0) {
    await page.waitForTimeout(settleMs);
  }
}

export class CaptureEngine {
  private browserPromise: Promise<Browser> | null = null;
  private readonly executablePath?: string;

  constructor(options?: { executablePath?: string }) {
    this.executablePath = resolveChromiumExecutable(options?.executablePath);
  }

  async getBrowser(): Promise<Browser> {
    if (!this.browserPromise) {
      this.browserPromise = chromium.launch({
        headless: true,
        ...(this.executablePath ? { executablePath: this.executablePath } : {}),
      });
    }
    return this.browserPromise;
  }

  async capture(spec: CaptureSpec): Promise<CaptureResult> {
    const viewport = spec.viewport ?? DEFAULT_VIEWPORT;
    const scale = spec.deviceScaleFactor ?? DEFAULT_SCALE;
    const browser = await this.getBrowser();

    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: scale,
      colorScheme: spec.colorScheme ?? "light",
      extraHTTPHeaders: spec.headers ? { ...spec.headers } : undefined,
    });

    try {
      if (spec.cookies && spec.cookies.length > 0) {
        const origin = new URL(spec.url).origin;
        await context.addCookies(
          spec.cookies.map((c) => ({
            name: c.name,
            value: c.value,
            ...(c.domain
              ? { domain: c.domain, path: c.path ?? "/" }
              : { url: c.url ?? origin }),
          })),
        );
      }

      if (spec.localStorage && Object.keys(spec.localStorage).length > 0) {
        const entries = Object.entries(spec.localStorage);
        await context.addInitScript((pairs) => {
          for (const [k, v] of pairs) {
            try {
              window.localStorage.setItem(k, v);
            } catch {
              // ignore opaque origins
            }
          }
        }, entries);
      }

      const page = await context.newPage();
      await page.goto(spec.url, { waitUntil: "networkidle", timeout: NAV_TIMEOUT_MS }).catch(
        async () => {
          // Pages with long-lived WebSockets/SSE never hit networkidle; fall back to load.
          await page.waitForLoadState("load", { timeout: NAV_TIMEOUT_MS });
        },
      );

      const steps = spec.steps ?? [];
      for (let i = 0; i < steps.length; i += 1) {
        await runStep(page, steps[i]!, i, steps.length);
      }

      await waitForPaint(page, spec.settleMs ?? 150);

      const buffer = await page.screenshot({
        type: "png",
        fullPage: spec.fullPage ?? false,
      });

      const dims = readPngDimensions(buffer);
      const naturalWidth = dims?.width ?? viewport.width * scale;
      const naturalHeight = dims?.height ?? viewport.height * scale;
      const width = Math.round(naturalWidth / scale);
      const height = Math.round(naturalHeight / scale);

      return {
        buffer,
        naturalWidth,
        naturalHeight,
        width,
        height,
        finalUrl: page.url(),
        pageTitle: await page.title(),
      };
    } finally {
      await context.close();
    }
  }

  /** Render raw HTML markup/prototype into a crisp 2x PNG snapshot for GPU-composited Canvas previews and annotated exports. */
  async captureHtml(opts: {
    readonly html: string;
    readonly width?: number;
    readonly height?: number;
    readonly deviceScaleFactor?: number;
    readonly colorScheme?: "light" | "dark";
    readonly settleMs?: number;
  }): Promise<CaptureResult> {
    const viewport = {
      width: Math.max(200, Math.min(3840, Math.round(opts.width ?? 1280))),
      height: Math.max(160, Math.min(3840, Math.round(opts.height ?? 800))),
    };
    const scale = opts.deviceScaleFactor ?? DEFAULT_SCALE;
    const browser = await this.getBrowser();

    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: scale,
      colorScheme: opts.colorScheme ?? "light",
    });

    try {
      const page = await context.newPage();
      await page.setContent(opts.html, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
      await waitForPaint(page, opts.settleMs ?? 80);

      const buffer = await page.screenshot({ type: "png", fullPage: false });
      const dims = readPngDimensions(buffer);
      const naturalWidth = dims?.width ?? viewport.width * scale;
      const naturalHeight = dims?.height ?? viewport.height * scale;
      return {
        buffer,
        naturalWidth,
        naturalHeight,
        width: Math.round(naturalWidth / scale),
        height: Math.round(naturalHeight / scale),
        finalUrl: "about:blank",
        pageTitle: await page.title(),
      };
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    if (!this.browserPromise) return;
    const browser = await this.browserPromise.catch(() => null);
    this.browserPromise = null;
    await browser?.close().catch(() => {});
  }
}
