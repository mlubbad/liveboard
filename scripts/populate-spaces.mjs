// Populates a multi-page Liveboard from a running web app (pass --base http://127.0.0.1:8787
// or set LIVEBOARD_DEMO_BASE) organized into Paper-style Pages, and renders proof screenshots.

import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { resolveChromiumExecutable } from "../packages/server/src/capture.ts";
import { startLiveboardServer } from "../packages/server/src/server.ts";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const baseIdx = process.argv.indexOf("--base");
const targetBase =
  (baseIdx !== -1 ? process.argv[baseIdx + 1] : undefined) ??
  process.env.LIVEBOARD_DEMO_BASE ??
  "http://127.0.0.1:8787";
const reset = process.argv.includes("--reset");
const dataDir = resolve(root, ".liveboard");
const shotsDir = join(root, ".liveboard-e2e-shots");
mkdirSync(shotsDir, { recursive: true });
if (reset) {
  rmSync(join(dataDir, "liveboard.jsonl"), { force: true });
}

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

const liveboard = await startLiveboardServer({ dataDir, port: 0 });
try {
  let commit = null;
  try {
    const hz = await fetch(`${targetBase}/healthz`).then((r) => r.json());
    commit = hz.commit ?? hz.sha ?? null;
  } catch {
    // ignore
  }

  const threadIdx = process.argv.indexOf("--thread");
  const threadId = threadIdx !== -1 ? process.argv[threadIdx + 1] : undefined;

  const { board } = await api(liveboard.url, "POST", "/api/liveboard/boards", {
    id: "brd_spaces_proof",
    name: "Spaces · Real App Map",
    description: `Captured live from ${targetBase}`,
    projectPath: root,
    ...(threadId ? { threadIds: [threadId] } : {}),
  }).catch(async () => {
    const snap = await api(liveboard.url, "GET", "/api/liveboard/boards/brd_spaces_proof");
    return { board: snap.board };
  });

  // Three Paper-style Pages inside the Spaces board
  const { page: pgFront } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    {
      id: "pag_sp_front",
      title: "1 Before sign-in · Marketing",
      description: "Front door (light & dark) and Pricing",
    },
  );
  const { page: pgEntry } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    {
      id: "pag_sp_entry",
      title: "2 Download & entry",
      description: "Desktop download, quick share, and private space access gate",
    },
  );
  const { page: pgMobile } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    {
      id: "pag_sp_mobile",
      title: "3 Mobile views",
      description: "390×844 responsive surfaces",
    },
  );

  const { section: secMarketing } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/sections`,
    {
      id: "sec_sp_marketing",
      pageId: pgFront.id,
      title: "Front door & Pricing",
      description: "1440×900 · Light and dark themes side by side",
      columns: 3,
    },
  );
  const { section: secEntry } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/sections`,
    {
      id: "sec_sp_entry",
      pageId: pgEntry.id,
      title: "Download, Quick Share & Access Gate",
      description: "1440×900 · Public onboarding & refusal surfaces",
      columns: 3,
    },
  );
  const { section: secMobile } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/sections`,
    {
      id: "sec_sp_mobile",
      pageId: pgMobile.id,
      title: "Before sign-in · Mobile",
      description: "390×844 responsive views",
      columns: 4,
    },
  );

  const marketingSpecs = [
    { id: "scr_sp_front_light", title: "Front door", route: "/", stateLabel: "Light", theme: "light" },
    { id: "scr_sp_front_dark", title: "Front door", route: "/", stateLabel: "Dark", theme: "dark" },
    { id: "scr_sp_pricing", title: "Pricing", route: "/pricing", stateLabel: "Light", theme: "light" },
  ];
  const entrySpecs = [
    { id: "scr_sp_download", title: "Desktop download", route: "/download", stateLabel: "Light", theme: "light" },
    { id: "scr_sp_new", title: "Quick share", route: "/new", stateLabel: "Light", theme: "light" },
    {
      id: "scr_sp_private",
      title: "Private space refusal",
      route: "/w/ws_demo_private",
      stateLabel: "Signed out",
      theme: "light",
    },
  ];
  const mobileSpecs = [
    { id: "scr_sp_m_front", title: "Front door", route: "/", stateLabel: "Mobile", theme: "light" },
    { id: "scr_sp_m_pricing", title: "Pricing", route: "/pricing", stateLabel: "Mobile", theme: "light" },
    { id: "scr_sp_m_download", title: "Download", route: "/download", stateLabel: "Mobile", theme: "light" },
    { id: "scr_sp_m_front_dark", title: "Front door", route: "/", stateLabel: "Mobile · Dark", theme: "dark" },
  ];

  for (const [secId, list, vp] of [
    [secMarketing.id, marketingSpecs, { width: 1440, height: 900 }],
    [secEntry.id, entrySpecs, { width: 1440, height: 900 }],
    [secMobile.id, mobileSpecs, { width: 390, height: 844 }],
  ]) {
    for (const item of list) {
      console.log(`Capturing ${item.title} (${item.route}, ${vp.width}x${vp.height}, ${item.theme})...`);
      await api(liveboard.url, "POST", `/api/liveboard/boards/${board.id}/screens/capture`, {
        id: item.id,
        sectionId: secId,
        title: item.title,
        route: item.route,
        stateLabel: item.stateLabel,
        persona: "Signed out",
        theme: item.theme,
        commit,
        capture: {
          url: `${targetBase}${item.route}`,
          viewport: vp,
          deviceScaleFactor: 2,
          colorScheme: item.theme,
          settleMs: 600,
        },
      });
    }
  }

  // Render proof screenshots showing the Paper-style collapsible Pages sidebar!
  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "light",
    });
    const page = await context.newPage();
    await page.goto(`${liveboard.url}/?board=${board.id}`, { waitUntil: "networkidle" });
    await page.locator('[data-liveboard-sidebar]').waitFor({ state: "visible" });
    await page.locator('[data-artboard="scr_sp_pricing"]').waitFor({ state: "visible" });
    await page.waitForTimeout(300);

    await page.screenshot({ path: join(shotsDir, "spaces-pages-light.png") });

    // Switch to Page 3 (Mobile views) and switch to Dark theme!
    await page.locator('[data-page-item="pag_sp_mobile"]').click();
    await page.locator('[data-artboard="scr_sp_m_front_dark"]').waitFor({ state: "visible" });
    await page.locator("[data-theme-toggle]").click();
    await page.waitForSelector('[data-liveboard-theme="dark"]');
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shotsDir, "spaces-pages-dark-mobile.png") });

    // Back to Page 1 in Dark theme to show the full Paper dark-panel look
    await page.locator('[data-page-item="pag_sp_front"]').click();
    await page.locator('[data-artboard="scr_sp_pricing"]').waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shotsDir, "spaces-pages-dark.png") });

    await context.close();
  } finally {
    await browser.close();
  }

  console.log(`\nPopulated 3-page Spaces board (10 screens) in ${dataDir}`);
  console.log(`Screenshots saved to ${shotsDir}/spaces-pages-{light,dark,dark-mobile}.png`);
} finally {
  await liveboard.close();
}
