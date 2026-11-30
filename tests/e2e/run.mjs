// True End-to-End Verification Suite for Liveboard Slice 1.
// Verifies against a real multi-page fixture app and real Chromium browser:
// 1. Headless HTTP API creates board + sections + Playwright captures (multi-persona cookies,
//    multi-step dialog open, dark theme) + raw PNG upload.
// 2. Real DOM layout geometry: exact 80 px artboard gaps horizontally & vertically, section
//    header left alignment with first artboard, light & dark ground colors.
// 3. Real pan & zoom performance: frame timing during continuous pan/pinch-zoom AND
//    strict assertion of 0 React re-renders during active gestures.
// 4. Live SSE sync: new screen captured via API appears in open canvas without reload.
// 5. Focus mode: double-click artboard -> centered screen, metadata, Open live href,
//    ArrowRight stepping, Esc restores exact saved canvas camera.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { readPngDimensions } from "../../packages/core/src/store.ts";
import { resolveChromiumExecutable } from "../../packages/server/src/capture.ts";
import { startLiveboardServer } from "../../packages/server/src/server.ts";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const shotsDir = join(root, ".liveboard-e2e-shots");
mkdirSync(shotsDir, { recursive: true });

// ---------------------------------------------------------------------------
// 1. Tiny real multi-page fixture app (signed-out, signed-in via cookie, interactive dialog)

function startFixtureApp() {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const cookie = req.headers.cookie ?? "";
    const signedIn = cookie.includes("fixture_user=alex");

    const layout = (title, body) => `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      background: #ffffff; color: #111827; padding: 48px; box-sizing: border-box;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #0f1117; color: #f3f4f6; }
      .card { background: #1a1d27; border-color: #2c3140; }
      dialog { background: #1a1d27; color: #f3f4f6; border-color: #363c4f; }
    }
    header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 32px; }
    .card { border: 1px solid #e5e7eb; border-radius: 12px; padding: 24px; max-width: 720px; }
    button { padding: 8px 16px; border-radius: 8px; border: 1px solid #d1d5db; background: #2563eb; color: #fff; font-weight: 600; cursor: pointer; }
    dialog { border: 1px solid #d1d5db; border-radius: 12px; padding: 24px; width: 420px; }
  </style>
</head>
<body>
  ${body}
</body>
</html>`;

    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (url.pathname === "/") {
      if (signedIn) {
        res.end(
          layout(
            "Home — Signed In",
            `<header><h1>Welcome back, Alex</h1><span>Northwind Team</span></header>
             <div class="card"><h2>Active Spaces</h2><p>8 waiting on you · 3 working now</p></div>`,
          ),
        );
      } else {
        res.end(
          layout(
            "Landing — Signed Out",
            `<header><h1>Fixture App</h1><button>Sign in</button></header>
             <div class="card"><h2>Review plans and designs together</h2><p>Public marketing front door.</p></div>`,
          ),
        );
      }
      return;
    }

    if (url.pathname === "/space/plan") {
      res.end(
        layout(
          "Launch Plan",
          `<header><h1>Launch Plan</h1><button id="share-btn" type="button">Share</button></header>
           <div class="card"><p>Every screen captured cleanly from the running app.</p></div>
           <dialog id="share-dialog" aria-label="Share space">
             <h2>Share Launch Plan</h2>
             <p>Anyone with the link can comment.</p>
           </dialog>
           <script>
             document.getElementById('share-btn').addEventListener('click', () => {
               document.getElementById('share-dialog').showModal();
             });
           </script>`,
        ),
      );
      return;
    }

    if (url.pathname === "/settings") {
      res.end(
        layout(
          "Team Settings",
          `<header><h1>Team Settings</h1></header>
           <div class="card"><h2>People</h2><p>Alex · Priya · Avery · Ben</p></div>`,
        ),
      );
      return;
    }

    if (url.pathname === "/slow") {
      const delayMs = Number(url.searchParams.get("ms") ?? 1200);
      setTimeout(() => {
        res.end(
          layout(
            "Live Checkout",
            `<header><h1>Live Checkout</h1><span>Step 2 of 2</span></header>
             <div class="card"><h2>Order summary</h2><p>8 Pro seats · $152.00 / mo</p></div>`,
          ),
        );
      }, delayMs);
      return;
    }

    res.end(layout("Not Found", `<h1>404 Not Found</h1>`));
  });

  return new Promise((resolveListen) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveListen({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  assert.ok(res.ok, `${method} ${path} failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
}

const dataDir = mkdtempSync(join(tmpdir(), "liveboard-e2e-"));
const fakeMcpHome = mkdtempSync(join(tmpdir(), "liveboard-e2e-home-"));
mkdirSync(join(fakeMcpHome, ".claude"), { recursive: true });
mkdirSync(join(fakeMcpHome, ".codex"), { recursive: true });
mkdirSync(join(fakeMcpHome, ".cursor"), { recursive: true });
mkdirSync(join(fakeMcpHome, ".config", "opencode"), { recursive: true });
writeFileSync(join(fakeMcpHome, ".claude.json"), JSON.stringify({ mcpServers: {} }, null, 2));
writeFileSync(join(fakeMcpHome, ".codex", "config.toml"), `model = "o3"\n`);

const fixture = await startFixtureApp();
const liveboard = await startLiveboardServer({ dataDir, port: 0, mcpHomeDir: fakeMcpHome });
const executablePath = resolveChromiumExecutable();
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });

try {
  console.log(`Liveboard E2E server: ${liveboard.url} | Fixture: ${fixture.url}`);

  // 1. Verify registry file matches Plannotator Inbox contract
  const registry = JSON.parse(readFileSync(liveboard.registryPath, "utf8"));
  assert.equal(registry.v, 1);
  assert.equal(registry.port, liveboard.port);
  assert.ok(registry.serverSession.startsWith("lbs_"));
  console.log("PASS 1/7: Discovery registry file matches contract");

  // 2. Headless API: create board, two sections, capture 5 screens (including 2 rows in section 1)
  const { board } = await api(liveboard.url, "POST", "/api/liveboard/boards", {
    name: "Fixture App Map",
    description: "Verified E2E board",
    projectPath: root,
    threadIds: ["msg_test_thread_1"],
  });

  const { section: secMain } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/sections`,
    { title: "Core Screens", description: "Signed-out and signed-in views", columns: 2 },
  );

  const { section: secDialogs } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/sections`,
    { title: "Dialogs & Dark", columns: 3 },
  );

  // Row 1 Col 1: Signed-out landing (1440x900)
  const { screen: scrLanding } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      sectionId: secMain.id,
      title: "Landing",
      stateLabel: "Signed out",
      persona: "Visitor",
      commit: "abc1234567",
      capture: { url: `${fixture.url}/`, viewport: { width: 1440, height: 900 } },
    },
  );

  // Row 1 Col 2: Signed-in home via isolated cookie (1440x900)
  const { screen: scrHome } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      sectionId: secMain.id,
      title: "Home",
      stateLabel: "Signed in",
      persona: "Alex (Admin)",
      commit: "abc1234567",
      capture: {
        url: `${fixture.url}/`,
        viewport: { width: 1440, height: 900 },
        cookies: [{ name: "fixture_user", value: "alex", url: fixture.url }],
      },
    },
  );

  // Row 2 Col 1: Plan page (1440x900) — tests vertical 80px row gap!
  const { screen: scrPlan } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      sectionId: secMain.id,
      title: "Launch Plan",
      stateLabel: "Default",
      note: "Primary document view",
      commit: "abc1234567",
      capture: { url: `${fixture.url}/space/plan`, viewport: { width: 1440, height: 900 } },
    },
  );

  // Section 2 Col 1: Multi-step Share dialog open in dark mode!
  const { screen: scrShareDialog } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      sectionId: secDialogs.id,
      title: "Launch Plan — Share Dialog",
      stateLabel: "Share open · Dark",
      commit: "abc1234567",
      capture: {
        url: `${fixture.url}/space/plan`,
        viewport: { width: 1440, height: 900 },
        colorScheme: "dark",
        steps: [
          { kind: "click", locator: { kind: "role", role: "button", name: "Share" } },
          { kind: "wait", locator: { kind: "role", role: "dialog" } },
        ],
      },
    },
  );

  // Section 2 Col 2: Raw PNG upload of a real 390x844 mobile screenshot (simulating iOS/Swift upload!)
  const mobileCap = await liveboard.capture.capture({
    url: `${fixture.url}/`,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const { screen: scrUpload } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/upload`,
    {
      sectionId: secDialogs.id,
      title: "Mobile Landing",
      stateLabel: "390×844 · Raw PNG upload",
      scale: 2,
      imageBase64: mobileCap.buffer.toString("base64"),
    },
  );
  assert.equal(scrUpload.image.width, 390);
  assert.equal(scrUpload.image.height, 844);
  console.log("PASS 2/7: Headless capture (cookies + steps + dark) and raw PNG upload work");

  // 3. Open Liveboard in real Chromium and verify verifiable layout facts
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  await page.goto(`${liveboard.url}/?board=${board.id}`, { waitUntil: "networkidle" });
  await page.locator(`[data-artboard="${scrLanding.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-artboard="${scrUpload.id}"]`).waitFor({ state: "visible" });

  // Measure real DOM bounding rects and zoom to verify exact 80 px gaps + section alignment!
  const geometry = await page.evaluate(
    ([id1, id2, id3, secId]) => {
      const world = document.querySelector("[data-liveboard-world]");
      const zoom = Number(world.dataset.cameraZoom);
      const r1 = document.querySelector(`[data-artboard-frame="${id1}"]`).getBoundingClientRect();
      const r2 = document.querySelector(`[data-artboard-frame="${id2}"]`).getBoundingClientRect();
      const r3 = document.querySelector(`[data-artboard-frame="${id3}"]`).getBoundingClientRect();
      const sh = document.querySelector(`[data-section-header="${secId}"]`).getBoundingClientRect();
      return {
        zoom,
        horizGapWorld: (r2.left - r1.right) / zoom,
        vertGapWorld: (r3.top - r1.bottom) / zoom,
        headerLeftDeltaWorld: Math.abs(sh.left - r1.left) / zoom,
        rowTopDeltaWorld: Math.abs(r2.top - r1.top) / zoom,
      };
    },
    [scrLanding.id, scrHome.id, scrPlan.id, secMain.id],
  );

  assert.ok(
    Math.abs(geometry.horizGapWorld - 80) < 0.5,
    `Expected 80px horizontal gap, got ${geometry.horizGapWorld}`,
  );
  assert.ok(
    Math.abs(geometry.vertGapWorld - 80) < 0.5,
    `Expected 80px vertical gap, got ${geometry.vertGapWorld}`,
  );
  assert.ok(
    geometry.headerLeftDeltaWorld < 0.5,
    `Expected section header aligned with artboard left edge, delta=${geometry.headerLeftDeltaWorld}`,
  );
  assert.ok(
    geometry.rowTopDeltaWorld < 0.5,
    `Expected row artboards top-aligned, delta=${geometry.rowTopDeltaWorld}`,
  );
  console.log(
    `PASS 3/7: Verified Paper geometry (hGap=${geometry.horizGapWorld.toFixed(2)}px, vGap=${geometry.vertGapWorld.toFixed(2)}px, headerAlign=${geometry.headerLeftDeltaWorld.toFixed(2)}px)`,
  );

  await page.screenshot({ path: join(shotsDir, "01-canvas-light.png") });

  // 4. Verify light and dark canvas ground switch
  const lightBg = await page.evaluate(() =>
    getComputedStyle(document.querySelector("[data-liveboard-root]")).backgroundColor,
  );
  await page.locator("[data-theme-toggle]").click();
  await page.waitForSelector('[data-liveboard-theme="dark"]');
  const darkBg = await page.evaluate(() =>
    getComputedStyle(document.querySelector("[data-liveboard-root]")).backgroundColor,
  );
  assert.notEqual(lightBg, darkBg, "Dark mode must change canvas ground color");
  await page.screenshot({ path: join(shotsDir, "02-canvas-dark.png") });
  // Switch back to light for rest of checks
  await page.locator("[data-theme-toggle]").click();
  await page.waitForSelector('[data-liveboard-theme="light"]');
  console.log(`PASS 4/7: Verified light (${lightBg}) vs dark (${darkBg}) canvas ground`);

  // 5. Verify 60+ fps pan & pinch-zoom performance AND literally ZERO React re-renders during gestures
  const perf = await page.evaluate(async () => {
    const canvas = document.querySelector("[data-liveboard-canvas]");
    const world = document.querySelector("[data-liveboard-world]");
    const beforeRenders = Number(canvas.dataset.renderCount);
    const beforeX = Number(world.dataset.cameraX);
    const beforeZoom = Number(world.dataset.cameraZoom);

    const frameTimes = [];
    let last = performance.now();

    // Dispatch 30 continuous pan + zoom wheel frames via rAF
    for (let i = 0; i < 30; i += 1) {
      await new Promise((resolveFrame) =>
        requestAnimationFrame((now) => {
          frameTimes.push(now - last);
          last = now;
          const isZoom = i >= 15;
          canvas.dispatchEvent(
            new WheelEvent("wheel", {
              deltaX: isZoom ? 0 : 28,
              deltaY: isZoom ? -14 : 18,
              ctrlKey: isZoom,
              clientX: 720,
              clientY: 450,
              bubbles: true,
              cancelable: true,
            }),
          );
          resolveFrame();
        }),
      );
    }
    // Wait one more frame so final rAF transform applies
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const afterRenders = Number(canvas.dataset.renderCount);
    const afterX = Number(world.dataset.cameraX);
    const afterZoom = Number(world.dataset.cameraZoom);
    const sorted = [...frameTimes.slice(1)].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)] ?? 0;

    return { beforeRenders, afterRenders, beforeX, afterX, beforeZoom, afterZoom, medianMs };
  });

  assert.equal(
    perf.afterRenders,
    perf.beforeRenders,
    `Expected 0 React re-renders during pan/zoom, got ${perf.afterRenders - perf.beforeRenders}`,
  );
  assert.notEqual(perf.afterX, perf.beforeX, "Camera X should have moved during pan");
  assert.ok(perf.afterZoom > perf.beforeZoom, "Camera zoom should have increased during pinch-zoom");
  assert.ok(
    perf.medianMs < 25,
    `Expected smooth frame budget (<25ms median in headless), got ${perf.medianMs.toFixed(1)}ms`,
  );
  console.log(
    `PASS 5/7: Verified 0 React re-renders during 30 pan/zoom frames (median frame=${perf.medianMs.toFixed(1)}ms, zoom ${perf.beforeZoom}->${perf.afterZoom})`,
  );

  // 6. Verify live SSE updates appear in the open canvas without page reload
  const { screen: scrSettings } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      sectionId: secMain.id,
      title: "Team Settings",
      stateLabel: "People tab",
      commit: "abc1234567",
      capture: { url: `${fixture.url}/settings`, viewport: { width: 1440, height: 900 } },
    },
  );
  await page.locator(`[data-artboard="${scrSettings.id}"]`).waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await page.locator("[data-artboard]").count(), 6, "Canvas should render 6 screens live over SSE");
  console.log("PASS 6/7: Live SSE delivered newly captured screen into open canvas with no reload");

  // 7. Verify Fit button, Focus mode ("bring to front"), Open live link, arrow stepping, and Esc camera restore
  await page.locator("[data-fit-btn]").click();
  await page.waitForTimeout(340); // let 260ms Fit glide settle

  const camBeforeFocus = await page.evaluate(() => {
    const w = document.querySelector("[data-liveboard-world]");
    return { x: Number(w.dataset.cameraX), y: Number(w.dataset.cameraY), zoom: Number(w.dataset.cameraZoom) };
  });

  await page.locator(`[data-artboard-frame="${scrPlan.id}"]`).dblclick();
  await page.locator(`[data-liveboard-focus="${scrPlan.id}"]`).waitFor({ state: "visible" });
  const openLiveHref = await page.locator("[data-focus-open-live]").getAttribute("href");
  assert.equal(openLiveHref, `${fixture.url}/space/plan`);
  await page.screenshot({ path: join(shotsDir, "03-focus-mode.png") });

  // Step right to next screen via keyboard
  await page.keyboard.press("ArrowRight");
  await page.locator(`[data-liveboard-focus="${scrSettings.id}"]`).waitFor({ state: "visible" });

  // Press Esc to return to exact saved canvas camera
  await page.keyboard.press("Escape");
  await page.locator("[data-liveboard-canvas]").waitFor({ state: "visible" });
  const camAfterFocus = await page.evaluate(() => {
    const w = document.querySelector("[data-liveboard-world]");
    return { x: Number(w.dataset.cameraX), y: Number(w.dataset.cameraY), zoom: Number(w.dataset.cameraZoom) };
  });
  assert.equal(camAfterFocus.x, camBeforeFocus.x, "Canvas X should restore after Esc");
  assert.equal(camAfterFocus.y, camBeforeFocus.y, "Canvas Y should restore after Esc");
  assert.equal(camAfterFocus.zoom, camBeforeFocus.zoom, "Canvas zoom should restore after Esc");
  console.log("PASS 7/10: Focus mode, Open live link, keyboard stepping, and Esc camera restore verified");

  // 8. Slice 2: Place a Plannotator message bubble right in Canvas mode + reply
  await page.locator('[data-tool-btn="comment"]').click();
  const planFrameBox = await page.locator(`[data-artboard-frame="${scrPlan.id}"]`).boundingBox();
  assert.ok(planFrameBox, "Plan artboard frame should have bounding box");
  await page.mouse.click(
    planFrameBox.x + planFrameBox.width * 0.45,
    planFrameBox.y + planFrameBox.height * 0.35,
  );
  await page.locator("[data-bubble-draft-input]").waitFor({ state: "visible" });
  await page.locator("[data-bubble-draft-input]").fill("Tighten spacing above Share button");
  await page.locator("[data-bubble-draft-save]").click();
  await page.locator('[data-bubble-number="1"]').waitFor({ state: "visible" });

  // Post a human reply inside the open message bubble card
  await page.locator("[data-bubble-reply-input]").fill("Matches our 8px grid");
  await page.locator("[data-bubble-reply-send]").click();
  await page.locator("[data-bubble-replies]").waitFor({ state: "visible" });
  const replyContent = await page.locator("[data-bubble-replies]").textContent();
  assert.ok(replyContent?.includes("Matches our 8px grid"), "Reply should render in bubble card");

  // Clicking outside the open comment box while Comment tool is still active must ONLY close it (never open a new box!)
  await page.mouse.click(
    planFrameBox.x + planFrameBox.width * 0.15,
    planFrameBox.y + planFrameBox.height * 0.78,
  );
  await page.locator("[data-bubble-card]").waitFor({ state: "hidden" });
  assert.equal(
    await page.locator("[data-bubble-composer]").count(),
    0,
    "Clicking outside an open comment box must not spawn a new comment composer",
  );
  // A subsequent click (now that nothing is open) opens a composer, and clicking outside closes that draft too
  await page.mouse.click(
    planFrameBox.x + planFrameBox.width * 0.15,
    planFrameBox.y + planFrameBox.height * 0.78,
  );
  await page.locator("[data-bubble-composer]").waitFor({ state: "visible" });
  await page.mouse.click(
    planFrameBox.x + planFrameBox.width * 0.82,
    planFrameBox.y + planFrameBox.height * 0.78,
  );
  await page.locator("[data-bubble-composer]").waitFor({ state: "hidden" });

  // Reset tool via Esc
  await page.keyboard.press("Escape");
  console.log("PASS 8/10: Message bubble comment, reply, and click-outside dismiss (no accidental re-open) verified");

  // 9. Slice 2: Draw an arrow & freehand circle in Focus mode and verify they persist back on Canvas
  await page.locator(`[data-artboard-frame="${scrPlan.id}"]`).dblclick();
  await page.locator(`[data-liveboard-focus="${scrPlan.id}"]`).waitFor({ state: "visible" });
  // Bubble #1 from Canvas mode is already visible in Focus mode — and clicking it opens its thread!
  await page.locator('[data-bubble-number="1"]').waitFor({ state: "visible" });
  await page.locator('[data-bubble-number="1"]').click();
  await page.locator("[data-bubble-card]").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");

  // Draw an arrow in coral red
  await page.locator('[data-tool-btn="arrow"]').click();
  await page.locator('[data-color-swatch="coral"]').click();
  const focusOverlayBox = await page.locator(`[data-anno-overlay="${scrPlan.id}"]`).boundingBox();
  assert.ok(focusOverlayBox, "Focus annotation overlay should have bounding box");
  await page.mouse.move(
    focusOverlayBox.x + focusOverlayBox.width * 0.68,
    focusOverlayBox.y + focusOverlayBox.height * 0.28,
  );
  await page.mouse.down();
  await page.mouse.move(
    focusOverlayBox.x + focusOverlayBox.width * 0.88,
    focusOverlayBox.y + focusOverlayBox.height * 0.1,
    { steps: 8 },
  );
  await page.mouse.up();
  await page.locator("[data-bubble-draft-input]").waitFor({ state: "visible" });
  await page.locator("[data-bubble-draft-input]").fill("Make Share button secondary here");
  await page.locator("[data-bubble-draft-save]").click();
  await page.locator('[data-bubble-number="2"]').waitFor({ state: "visible" });

  // Draw a freehand circle
  await page.locator('[data-tool-btn="draw"]').click();
  await page.locator('[data-color-swatch="amber"]').click();
  const cx = focusOverlayBox.x + focusOverlayBox.width * 0.25;
  const cy = focusOverlayBox.y + focusOverlayBox.height * 0.35;
  await page.mouse.move(cx + 60, cy);
  await page.mouse.down();
  for (let step = 1; step <= 16; step += 1) {
    const theta = (step / 16) * Math.PI * 2;
    await page.mouse.move(cx + Math.cos(theta) * 60, cy + Math.sin(theta) * 38);
  }
  await page.mouse.up();
  await page.locator("[data-bubble-draft-input]").waitFor({ state: "visible" });
  await page.locator("[data-bubble-draft-input]").fill("Check card border contrast");
  await page.locator("[data-bubble-draft-save]").click();
  await page.locator('[data-bubble-number="3"]').waitFor({ state: "visible" });
  await page.screenshot({ path: join(shotsDir, "04-focus-annotated.png") });

  // Esc rung 1: close bubble card; Esc rung 2: exit draw tool to select; Esc rung 3: return to Canvas
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator("[data-liveboard-canvas]").waitFor({ state: "visible" });
  // All 3 bubbles exist on the Canvas artboard too!
  await page.locator(`[data-artboard="${scrPlan.id}"] [data-bubble-number="3"]`).waitFor({ state: "visible" });
  console.log("PASS 9/10: Arrow + freehand markup in Focus mode persisted cleanly back to Canvas mode");

  // 10. Slice 2: Agent API read + composited full & cropped PNG export + agent reply & resolve over SSE
  const annList = await api(
    liveboard.url,
    "GET",
    `/api/liveboard/boards/${board.id}/annotations?status=open`,
  );
  assert.equal(annList.annotations.length, 3, "Agent should see 3 open annotations");
  const arrowAnn = annList.annotations.find((a) => a.number === 2);
  assert.ok(arrowAnn, "Annotation #2 (arrow) should exist");
  assert.equal(arrowAnn.screen.title, "Launch Plan");
  assert.equal(arrowAnn.markup[0].kind, "arrow");

  // Fetch composited full PNG and cropped PNG from server
  const fullRes = await fetch(`${liveboard.url}${arrowAnn.annotatedImageUrl}`);
  assert.equal(fullRes.status, 200);
  const fullPng = Buffer.from(await fullRes.arrayBuffer());
  const fullDims = readPngDimensions(fullPng);
  assert.ok(fullDims && fullDims.width >= 1440, `Expected full annotated PNG, got ${JSON.stringify(fullDims)}`);
  const rawAsset = liveboard.store.readAsset(scrPlan.image.hash);
  assert.notEqual(
    fullPng.equals(rawAsset.buffer),
    true,
    "Composited annotated PNG must differ from raw unannotated PNG",
  );
  writeFileSync(join(shotsDir, "05-agent-composited-full.png"), fullPng);

  const cropRes = await fetch(`${liveboard.url}${arrowAnn.cropImageUrl}`);
  assert.equal(cropRes.status, 200);
  const cropPng = Buffer.from(await cropRes.arrayBuffer());
  const cropDims = readPngDimensions(cropPng);
  assert.ok(
    cropDims && cropDims.width < fullDims.width && cropDims.height < fullDims.height,
    `Expected cropped PNG smaller than full screen, got ${JSON.stringify(cropDims)}`,
  );
  writeFileSync(join(shotsDir, "06-agent-composited-crop.png"), cropPng);

  // Agent resolves annotation #2 via API -> open canvas count drops from 3 to 2 live via SSE!
  await api(liveboard.url, "PATCH", `/api/liveboard/annotations/${arrowAnn.id}`, {
    status: "resolved",
  });
  await page.waitForFunction(
    () => document.querySelector("[data-open-annotations-count]")?.textContent?.trim() === "2",
    { timeout: 5000 },
  );
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log(
    `PASS 10/11: Agent API, composited PNG (${fullDims.width}×${fullDims.height}), crop PNG (${cropDims.width}×${cropDims.height}), and live SSE resolve verified`,
  );

  // 11. Separate Pages inside a board + collapsible Paper-style left sidebar + per-page camera memory
  // Create two explicit Pages (page 1 inherits existing legacy sections; page 2 gets its own screen)
  const { page: pageMain } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    { title: "1 Main screens" },
  );
  const { page: pageSettings } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    { title: "2 Settings & billing" },
  );
  const { screen: scrBilling } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      pageId: pageSettings.id,
      sectionTitle: "Account",
      title: "Billing",
      stateLabel: "Owner",
      capture: { url: `${fixture.url}/settings`, viewport: { width: 1440, height: 900 } },
    },
  );

  // Sidebar automatically opens over SSE as soon as 2+ pages exist!
  await page.locator("[data-liveboard-sidebar]").waitFor({ state: "visible" });
  await page.locator(`[data-page-item="${pageMain.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-page-item="${pageSettings.id}"]`).waitFor({ state: "visible" });

  // Remember Page 1 camera, zoom in slightly, switch to Page 2, verify Page 2 only has Billing
  await page.locator("[data-liveboard-canvas]").hover();
  await page.mouse.wheel(0, -180);
  await page.waitForTimeout(80);
  const camPage1 = await page.evaluate(() => {
    const w = document.querySelector("[data-liveboard-world]");
    return { x: Number(w.dataset.cameraX), y: Number(w.dataset.cameraY), zoom: Number(w.dataset.cameraZoom) };
  });

  await page.locator(`[data-page-item="${pageSettings.id}"]`).click();
  await page.locator(`[data-artboard="${scrBilling.id}"]`).waitFor({ state: "visible" });
  assert.equal(
    await page.locator(`[data-artboard="${scrPlan.id}"]`).count(),
    0,
    "Page 2 canvas must NOT render Page 1 screens",
  );

  // Switch back to Page 1 -> exact saved camera restored!
  await page.locator(`[data-page-item="${pageMain.id}"]`).click();
  await page.locator(`[data-artboard="${scrPlan.id}"]`).waitFor({ state: "visible" });
  const camPage1Restored = await page.evaluate(() => {
    const w = document.querySelector("[data-liveboard-world]");
    return { x: Number(w.dataset.cameraX), y: Number(w.dataset.cameraY), zoom: Number(w.dataset.cameraZoom) };
  });
  assert.equal(camPage1Restored.x, camPage1.x, "Page 1 camera X should restore on return");
  assert.equal(camPage1Restored.y, camPage1.y, "Page 1 camera Y should restore on return");
  assert.equal(camPage1Restored.zoom, camPage1.zoom, "Page 1 camera zoom should restore on return");

  // Click nested sidebar subsections -> active subsection stays highlighted while centered and tracks navigation
  await page.locator(`[data-sidebar-section="${secDialogs.id}"]`).click();
  await page.waitForTimeout(340);
  await page
    .locator(`[data-sidebar-section="${secDialogs.id}"][data-sidebar-section-active="1"]`)
    .waitFor({ state: "visible" });
  await page.screenshot({ path: join(shotsDir, "18-subsection-highlight.png") });
  await page.locator(`[data-sidebar-section="${secMain.id}"]`).click();
  await page.waitForTimeout(340);
  await page
    .locator(`[data-sidebar-section="${secMain.id}"][data-sidebar-section-active="1"]`)
    .waitFor({ state: "visible" });
  assert.equal(
    await page.locator(`[data-sidebar-section="${secDialogs.id}"][data-sidebar-section-active="1"]`).count(),
    0,
    "Previous subsection highlight should clear when navigating to another subsection",
  );
  await page.locator("[data-fit-btn]").click();
  await page.waitForTimeout(340);
  assert.equal(
    await page.locator('[data-sidebar-section-active="1"]').count(),
    0,
    "Fit board should clear single-section highlight",
  );

  // Create a 3rd page directly from the sidebar + button
  await page.locator("[data-add-page-btn]").click();
  await page.locator("[data-add-page-input]").fill("3 Mobile flows");
  await page.locator("[data-add-page-input]").press("Enter");
  await page.locator("[data-page-empty]").waitFor({ state: "visible" });

  // Collapse and re-expand sidebar cleanly
  await page.locator("[data-sidebar-toggle]").click();
  await page.locator("[data-liveboard-sidebar]").waitFor({ state: "hidden" });
  await page.keyboard.press("[");
  await page.locator("[data-liveboard-sidebar]").waitFor({ state: "visible" });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 11/12: Separate Pages, collapsible sidebar, inline page creation, and per-page camera memory verified");

  // 12. Live viewer focus reporting, page dividers, and one-click in-place recapture
  const { page: divider } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    { kind: "divider", title: "Archive" },
  );
  await page.locator(`[data-page-divider="${divider.id}"]`).waitFor({ state: "visible" });

  // Switch back to Page 1 -> focus endpoint knows the browser is on Page 1!
  await page.locator(`[data-page-item="${pageMain.id}"]`).click();
  await page.locator(`[data-artboard="${scrPlan.id}"]`).waitFor({ state: "visible" });
  await page.waitForFunction(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/liveboard/focus`);
    const data = await res.json();
    return Boolean(data.viewerFocus && data.viewerFocus.mode === "canvas");
  }, liveboard.url);
  const focusNow = await api(liveboard.url, "GET", "/api/liveboard/focus");
  assert.equal(focusNow.viewerFocus.pageId, pageMain.id, "Server must track active viewer pageId");

  // Click one-click Refresh button on Launch Plan and verify existing bubble count stays intact
  const prevCapturedAt = liveboard.store.getScreen(scrPlan.id).capturedAt;
  await page.locator(`[data-recapture-btn="${scrPlan.id}"]`).click({ force: true });
  await page.waitForFunction(
    async ({ baseUrl, bid, sid, prev }) => {
      const snap = await fetch(`${baseUrl}/api/liveboard/boards/${bid}`).then((r) => r.json());
      const sc = snap.screens.find((s) => s.id === sid);
      return Boolean(sc && sc.capturedAt !== prev);
    },
    { baseUrl: liveboard.url, bid: board.id, sid: scrPlan.id, prev: prevCapturedAt },
  );
  assert.equal(
    liveboard.store.listAnnotations(board.id, { screenId: scrPlan.id }).length,
    3,
    "In-place recapture must preserve all existing comment bubbles",
  );
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 12/13: Live viewer focus, sidebar page dividers, and one-click in-place recapture verified");

  // 13. Connect your agent modal: one-click MCP auto-install, live connected badges, manual setup & copy prompt
  await page.locator("[data-connect-agents-btn]").click();
  await page.locator("[data-connect-modal]").waitFor({ state: "visible" });
  for (const agentId of ["claude", "codex", "cursor", "opencode", "antigravity", "pi", "vscode", "other"]) {
    await page.locator(`[data-agent-tab="${agentId}"]`).waitFor({ state: "visible" });
  }

  // Click "Add to Claude" -> updates temp ~/.claude.json, lights up connected status, and shows /reload-plugins hint!
  await page.locator('[data-agent-install-btn="claude"]').click();
  await page.locator('[data-agent-connected="claude"]').waitFor({ state: "visible" });
  await page.locator("[data-agent-installed-status]").waitFor({ state: "visible" });
  await page.locator('[data-agent-reload-hint="claude"]').waitFor({ state: "visible" });
  const reloadText = await page.locator('[data-agent-reload-hint="claude"]').textContent();
  assert.ok(reloadText?.includes("/reload-plugins"), "Claude connected state must tell user to run /reload-plugins");
  const installedClaude = JSON.parse(readFileSync(join(fakeMcpHome, ".claude.json"), "utf8"));
  assert.ok(installedClaude.mcpServers.liveboard, "One-click Add to Claude must write ~/.claude.json");

  // Switch to Codex tab, click "Add to Codex" -> updates temp ~/.codex/config.toml!
  await page.locator('[data-agent-tab="codex"]').click();
  await page.locator('[data-agent-install-btn="codex"]').click();
  await page.locator('[data-agent-connected="codex"]').waitFor({ state: "visible" });
  const installedCodex = readFileSync(join(fakeMcpHome, ".codex", "config.toml"), "utf8");
  assert.ok(installedCodex.includes("[mcp_servers.liveboard]"), "One-click Add to Codex must write config.toml");

  // Expand "Or, install manually" and click Copy connect prompt
  await page.locator("[data-manual-toggle]").click();
  await page.locator("[data-manual-body]").waitFor({ state: "visible" });
  await page.locator("[data-copy-connect-prompt]").click();

  // Close via Done and verify sidebar pill shows the 4 Plannotator agent marks and connected count 2!
  await page.locator("[data-connect-done]").click();
  await page.locator("[data-connect-modal]").waitFor({ state: "hidden" });
  for (const mark of ["claude", "codex", "pi", "opencode"]) {
    await page.locator(`[data-connect-pill-icon="${mark}"]`).waitFor({ state: "visible" });
  }
  const connectedBadge = await page.locator("[data-connected-agents-count]").textContent();
  assert.equal(connectedBadge?.trim(), "2", "Sidebar connect pill should display 2 connected agents");

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 13/14: Connect your agent modal, one-click Claude/Codex MCP install, manual view, and connected count verified");

  // 14. Storyboards: create a pending storyboard request in sidebar -> agent streams user & behind-the-scenes beats -> step through beats
  await page.locator("[data-add-storyboard-btn]").click();
  await page.locator("[data-add-storyboard-title]").fill("Invite teammate");
  await page.locator("[data-add-storyboard-prompt]").fill("Owner sends invite, email goes out, invitee joins.");
  await page.locator("[data-add-storyboard-submit]").click();

  // Pending storyboard card + Copy prompt button appear immediately, and sidebar shows Pending pill
  await page.locator("[data-storyboard-empty]").waitFor({ state: "visible" });
  await page.locator("[data-copy-storyboard-prompt]").waitFor({ state: "visible" });
  const sbPageId = await page.locator("[data-storyboard-empty]").getAttribute("data-storyboard-empty");
  assert.ok(sbPageId, "Created storyboard should expose its page ID");
  await page.locator(`[data-storyboard-pending="${sbPageId}"]`).waitFor({ state: "visible" });

  // Simulate agent picking up the pending storyboard over API/MCP: beat 1 (user), beat 2 (system), beat 3 (user)
  await api(liveboard.url, "POST", `/api/liveboard/boards/${board.id}/screens/capture`, {
    pageId: sbPageId,
    sectionTitle: "Happy path",
    title: "Owner opens team settings",
    beat: { kind: "user" },
    capture: { url: `${fixture.url}/settings`, viewport: { width: 1280, height: 800 } },
  });
  const { screen: sysCard } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/system-beat`,
    {
      pageId: sbPageId,
      sectionTitle: "Happy path",
      title: "Invite email sent",
      description: "Signed 7-day invite token emailed to teammate",
      transitionLabel: "Clicks Send invite",
    },
  );
  const { screen: beat3 } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      pageId: sbPageId,
      sectionTitle: "Happy path",
      title: "Teammate lands in workspace",
      beat: { kind: "user", transitionLabel: "Clicks invite link" },
      capture: {
        url: `${fixture.url}/`,
        viewport: { width: 1280, height: 800 },
        cookies: [{ name: "fixture_user", value: "alex", url: fixture.url }],
      },
    },
  );

  // Pending badge clears automatically, system beat card + directional connectors + stepper appear live over SSE!
  await page.locator(`[data-system-beat="${sysCard.id}"]`).waitFor({ state: "visible", timeout: 5000 });
  await page.locator(`[data-beat-connector="${sysCard.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-beat-connector="${beat3.id}"]`).waitFor({ state: "visible" });
  await page.locator("[data-storyboard-stepper]").waitFor({ state: "visible" });
  await page.locator(`[data-storyboard-pending="${sbPageId}"]`).waitFor({ state: "hidden" });

  // Step through beats with Next button & keyboard ArrowRight
  await page.locator("[data-stepper-next]").click();
  await page.waitForTimeout(80);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(80);
  await page.screenshot({ path: join(shotsDir, "07-storyboard-canvas.png") });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 14/15: Storyboards sidebar, pending request + copy prompt, behind-the-scenes beats, arrows, and stepper verified");

  // 15. HTML mockups & interactive prototypes + vertically stacked per-screen next-state action buttons (Canvas & Focus)
  const { page: pageProto } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    { title: "4 Interactive prototypes" },
  );
  const protoDefaultHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; }
  body { margin: 0; min-height: 100vh; background: #0f172a; color: #f8fafc; padding: 48px; display: flex; align-items: center; justify-content: center; }
  .card { width: 540px; background: #1e293b; border: 1px solid rgba(255,255,255,0.12); border-radius: 18px; padding: 32px; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
  h1 { margin: 0 0 8px; font-size: 24px; letter-spacing: -0.02em; }
  p { margin: 0 0 24px; color: #94a3b8; font-size: 14px; line-height: 1.5; }
  .row { display: flex; gap: 12px; align-items: center; }
  button { border: 0; border-radius: 10px; padding: 10px 18px; font-size: 14px; font-weight: 600; cursor: pointer; background: #3b82f6; color: #fff; }
  button:hover { background: #2563eb; }
  .status { font-size: 13px; color: #34d399; font-weight: 600; }
</style></head>
<body>
  <div class="card">
    <h1>Release Checklist</h1>
    <p>Interactive HTML prototype rendered natively in Liveboard Focus mode with crisp 2x snapshots on Canvas.</p>
    <div class="row">
      <button id="proto-cta" type="button">Publish draft</button>
      <span id="proto-status" class="status">Ready</span>
    </div>
  </div>
  <script>
    let count = 0;
    document.getElementById("proto-cta").addEventListener("click", () => {
      count += 1;
      document.getElementById("proto-status").textContent = "Published (" + count + ")";
    });
  </script>
</body>
</html>`;

  const protoShareHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; }
  body { margin: 0; min-height: 100vh; background: #0f172a; color: #f8fafc; padding: 48px; display: flex; align-items: center; justify-content: center; }
  .modal { width: 460px; background: #1e293b; border: 1px solid #3b82f6; border-radius: 18px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,0.6); }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: rgba(52,211,153,0.18); color: #34d399; font-size: 12px; font-weight: 600; margin-bottom: 12px; }
  h2 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0; color: #cbd5e1; font-size: 14px; }
</style></head>
<body>
  <div class="modal" data-share-modal="1">
    <div class="badge">Link ready</div>
    <h2>Share release link</h2>
    <p>Anyone in Northwind can review this prototype and pin comments.</p>
  </div>
</body>
</html>`;

  const protoErrorHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; }
  body { margin: 0; min-height: 100vh; background: #0f172a; color: #f8fafc; padding: 48px; display: flex; align-items: center; justify-content: center; }
  .alert { width: 460px; background: #2c1519; border: 1px solid #ef4444; border-radius: 18px; padding: 28px; }
  h2 { margin: 0 0 8px; font-size: 20px; color: #fca5a5; }
  p { margin: 0; color: #fecaca; font-size: 14px; }
</style></head>
<body>
  <div class="alert" data-error-state="1">
    <h2>Publish blocked</h2>
    <p>Two required checks have not passed yet. Retry once CI finishes.</p>
  </div>
</body>
</html>`;

  const { screen: scrProto } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/html`,
    {
      pageId: pageProto.id,
      sectionTitle: "Release flow",
      title: "Release Checklist",
      stateLabel: "Default",
      width: 1040,
      height: 680,
      html: protoDefaultHtml,
    },
  );
  const { screen: scrProtoWithShare } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/screens/${scrProto.id}/states`,
    {
      label: "Click Share",
      description: "Opens share link modal",
      html: protoShareHtml,
    },
  );
  const stShare = scrProtoWithShare.states.at(-1);
  const { screen: scrProtoWithError } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/screens/${scrProto.id}/states`,
    {
      label: "Publish blocked",
      description: "Shows CI error banner",
      html: protoErrorHtml,
    },
  );
  const stError = scrProtoWithError.states.at(-1);

  // Also add a PNG screen on the same page with an inline next-state button to prove states work on PNGs too!
  const { screen: scrPngWithState } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      pageId: pageProto.id,
      sectionTitle: "Release flow",
      title: "Live App View",
      stateLabel: "Dashboard",
      capture: { url: `${fixture.url}/`, viewport: { width: 1040, height: 680 } },
    },
  );
  const { screen: scrPngUpdated } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/screens/${scrPngWithState.id}/states`,
    {
      label: "Click Settings",
      capture: { url: `${fixture.url}/settings`, viewport: { width: 1040, height: 680 } },
    },
  );
  const stPngSettings = scrPngUpdated.states.at(-1);

  // Navigate to the Prototypes page and verify HTML badge + Canvas state rail swap on PNG screen
  await page.locator(`[data-page-item="${pageProto.id}"]`).click();
  await page.locator(`[data-artboard="${scrProto.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-html-badge="${scrProto.id}"]`).waitFor({ state: "visible" });

  // Select the PNG screen so its Canvas state rail appears, swap its state in place, and verify img src changes!
  await page.locator(`[data-artboard-frame="${scrPngWithState.id}"]`).click();
  const pngImg = page.locator(`[data-artboard-frame="${scrPngWithState.id}"] img`);
  const pngSrcBefore = await pngImg.getAttribute("src");
  await page.locator(`[data-state-rail="${scrPngWithState.id}"] [data-state-btn="${stPngSettings.id}"]`).click();
  const pngSrcAfter = await pngImg.getAttribute("src");
  assert.notEqual(pngSrcAfter, pngSrcBefore, "Clicking a Canvas state button must swap the artboard image in place");

  // Zoom slightly closer and capture Canvas screenshot showing stacked state buttons on both HTML and PNG screens!
  await page.locator('[aria-label="Zoom in"]').click();
  await page.waitForTimeout(120);
  await page.locator(`[data-artboard-frame="${scrProto.id}"]`).click();
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(shotsDir, "08-html-states-canvas.png") });

  await page.locator(`[data-state-rail="${scrPngWithState.id}"] [data-state-btn="default"]`).click();
  assert.equal(await pngImg.getAttribute("src"), pngSrcBefore, "Clicking Default must restore original image");

  // Double-click the HTML prototype to enter Focus mode
  await page.locator(`[data-artboard-frame="${scrProto.id}"]`).dblclick();
  await page.locator(`[data-liveboard-focus="${scrProto.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-liveboard-html-frame="${scrProto.id}"]`).waitFor({ state: "visible" });
  await page.locator("[data-focus-state-rail]").waitFor({ state: "visible" });

  // Interact with the REAL live HTML prototype inside the sandboxed iframe!
  const protoFrame = page.frameLocator(`[data-liveboard-html-frame="${scrProto.id}"]`);
  await protoFrame.locator("#proto-cta").click();
  assert.equal(
    await protoFrame.locator("#proto-status").textContent(),
    "Published (1)",
    "Live HTML prototype iframe must respond to real clicks in Focus mode",
  );
  await page.screenshot({ path: join(shotsDir, "09-html-states-focus-interactive.png") });

  // Click "Click Share" in the Focus state rail -> iframe swaps cleanly to Share modal HTML!
  await page.locator(`[data-focus-state-btn="${stShare.id}"]`).click();
  await protoFrame.locator("[data-share-modal]").waitFor({ state: "visible" });
  assert.equal(
    (await page.locator("[data-focus-active-state]").textContent())?.trim(),
    "Click Share",
  );
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(shotsDir, "10-html-states-focus-swapped.png") });

  // Click "Publish blocked" -> swaps cleanly to error banner HTML!
  await page.locator(`[data-focus-state-btn="${stError.id}"]`).click();
  await protoFrame.locator("[data-error-state]").waitFor({ state: "visible" });

  // Switch back to Default, toggle Snapshot mode, then back to Live HTML
  await page.locator('[data-focus-state-btn="default"]').click();
  await protoFrame.locator("#proto-cta").waitFor({ state: "visible" });
  await page.locator('[data-focus-view="snapshot"]').click();
  await page.locator(`[data-liveboard-html-frame="${scrProto.id}"]`).waitFor({ state: "hidden" });
  await page.locator('[data-focus-view="html"]').click();
  await page.locator(`[data-liveboard-html-frame="${scrProto.id}"]`).waitFor({ state: "visible" });

  // Switch to Comment tool and pin a bubble right over the live HTML prototype!
  await page.locator('[data-tool-btn="comment"]').click();
  const focusFrameBox = await page.locator(".lb-focus-frame").boundingBox();
  assert.ok(focusFrameBox, "Focus frame bounding box must exist");
  await page.mouse.click(focusFrameBox.x + focusFrameBox.width * 0.45, focusFrameBox.y + focusFrameBox.height * 0.4);
  await page.locator("[data-bubble-draft-input]").waitFor({ state: "visible" });
  await page.locator("[data-bubble-draft-input]").fill("Bump contrast on the Publish CTA");
  await page.locator("[data-bubble-draft-save]").click();
  await page.locator("[data-bubble-marker]").first().waitFor({ state: "visible" });

  // Exit Focus back to Canvas via Esc (1: close open bubble card, 2: reset tool to select, 3: exit Focus)
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator("[data-liveboard-canvas]").waitFor({ state: "visible" });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 15/16: HTML prototypes (live Focus iframe + 2x Canvas snapshot) and vertically stacked next-state buttons verified");

  // 16. Proposed changes & Before/After visual diffs (Option A + B + Focus Split / Side-by-side / Live HTML After)
  const { page: pageDiffs } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/pages`,
    { title: "5 Proposed diffs" },
  );
  const { screen: scrUpgrade } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      pageId: pageDiffs.id,
      sectionTitle: "Billing proposal",
      title: "Upgrade plan",
      stateLabel: "Current",
      capture: { url: `${fixture.url}/settings`, viewport: { width: 1040, height: 680 } },
    },
  );
  const proposedUpgradeHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; }
  body { margin: 0; min-height: 100vh; background: #ffffff; color: #18181b; padding: 48px; }
  .bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
  .toggle { display: inline-flex; background: #f4f4f5; padding: 3px; border-radius: 8px; font-size: 12px; border: 1px solid #e4e4e7; }
  .toggle span { padding: 5px 12px; border-radius: 6px; }
  .toggle .on { background: #18181b; color: #fff; font-weight: 600; }
  h1 { margin: 0 0 8px; font-size: 26px; letter-spacing: -0.02em; }
  p { margin: 0 0 28px; color: #52525b; font-size: 14px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  .card { border: 1px solid #e4e4e7; border-radius: 12px; padding: 24px; background: #fafafa; }
  .card.pro { background: #fff; border: 1.5px solid #2563eb; }
  .price { font-size: 30px; font-weight: 600; margin: 10px 0; }
  button { margin-top: 16px; width: 100%; height: 38px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-weight: 600; font-size: 13px; cursor: pointer; }
</style></head>
<body>
  <div class="bar">
    <strong>Northwind Billing</strong>
    <div class="toggle"><span>Monthly</span><span class="on">Annual · Save 20%</span></div>
  </div>
  <h1>Upgrade to Pro</h1>
  <p>Per-seat pricing with instant annual savings and transparent proration.</p>
  <div class="grid">
    <div class="card"><div>Starter</div><div class="price">$10</div><div>Up to 3 boards</div></div>
    <div class="card pro">
      <div><strong>Pro</strong></div>
      <div class="price">$19 / seat</div>
      <div>Unlimited boards and SSO</div>
      <button id="proposed-upgrade-btn" type="button">Upgrade to Pro</button>
    </div>
  </div>
  <script>
    document.getElementById("proposed-upgrade-btn").addEventListener("click", (e) => {
      e.target.textContent = "Upgrading…";
    });
  </script>
</body>
</html>`;
  const { screen: scrUpgradeWithDiff } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/screens/${scrUpgrade.id}/states`,
    {
      kind: "proposed",
      label: "Path A · Annual toggle",
      description: "Removed legacy notice, added inline annual toggle, tightened Pro card",
      recommended: true,
      html: proposedUpgradeHtml,
    },
  );
  const stProposed = scrUpgradeWithDiff.states.find((s) => s.kind === "proposed");
  assert.ok(stProposed, "Proposed state must be attached");
  const { screen: scrUpgradeWithPathB } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/screens/${scrUpgrade.id}/states`,
    {
      kind: "proposed",
      label: "Path B · Compact cards",
      description: "Compact single-row pricing cards",
      html: proposedUpgradeHtml.replace("Upgrade to Pro", "Go Pro Today"),
    },
  );
  const stPathB = scrUpgradeWithPathB.states.find((s) => s.label.startsWith("Path B"));
  assert.ok(stPathB, "Second proposed option must be attached");
  await api(liveboard.url, "POST", `/api/liveboard/screens/${scrUpgrade.id}/states`, {
    kind: "state",
    label: "Annual toggle",
    capture: { url: `${fixture.url}/`, viewport: { width: 1040, height: 680 } },
  });

  const { screen: scrAdded } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/html`,
    {
      pageId: pageDiffs.id,
      sectionTitle: "Billing proposal",
      title: "Seat estimator",
      width: 1040,
      height: 680,
      proposal: { kind: "addition", summary: "New step to preview prorated seats before checkout" },
      html: `<!doctype html><html><body style="margin:0;padding:48px;font-family:-apple-system,sans-serif;background:#fff;color:#18181b"><h1>Estimate your team cost</h1><p style="color:#52525b">8 active seats · $152.00 prorated today.</p></body></html>`,
    },
  );
  const { screen: scrRemoved } = await api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      pageId: pageDiffs.id,
      sectionTitle: "Billing proposal",
      title: "Legacy sales quote",
      proposal: { kind: "removal", summary: "Replaced by self-serve Seat estimator" },
      capture: { url: `${fixture.url}/`, viewport: { width: 1040, height: 680 } },
    },
  );

  // Navigate to the Proposed diffs page and verify sidebar diff count + all 3 diff tags + See proposed change action
  await page.locator(`[data-page-item="${pageDiffs.id}"]`).click();
  await page.locator(`[data-artboard="${scrUpgrade.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-page-proposal-count="${pageDiffs.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-artboard="${scrUpgrade.id}"] [data-proposal-badge="change"]`).waitFor({ state: "visible" });
  await page.locator(`[data-artboard="${scrAdded.id}"] [data-proposal-badge="addition"]`).waitFor({ state: "visible" });
  await page.locator(`[data-artboard="${scrRemoved.id}"] [data-proposal-badge="removal"]`).waitFor({ state: "visible" });
  await page.locator(`[data-compare-btn="${scrUpgrade.id}"]`).waitFor({ state: "visible" });

  // Recommended option (Path A) is ALREADY on the front of the Canvas automatically (not stale Before)!
  const frontSrcInitial = await page
    .locator(`[data-artboard-frame="${scrUpgrade.id}"] img`)
    .getAttribute("src");
  assert.ok(
    frontSrcInitial?.includes(stProposed.image.hash),
    "Canvas must automatically show the agent-recommended proposed option on the front",
  );

  // Select artboard -> verify recommended star on Path A, then pick Path B -> persists to server decision!
  await page.locator(`[data-artboard-frame="${scrUpgrade.id}"]`).click();
  await page
    .locator(`[data-state-rail="${scrUpgrade.id}"] [data-state-btn="${stProposed.id}"][data-state-recommended="1"]`)
    .waitFor({ state: "visible" });
  await page.locator(`[data-state-rail="${scrUpgrade.id}"] [data-state-btn="${stPathB.id}"]`).click();
  await page
    .locator(`[data-state-rail="${scrUpgrade.id}"] [data-state-btn="${stPathB.id}"][data-state-picked="1"]`)
    .waitFor({ state: "visible", timeout: 4000 });
  const frontSrcAfterPick = await page
    .locator(`[data-artboard-frame="${scrUpgrade.id}"] img`)
    .getAttribute("src");
  assert.ok(
    frontSrcAfterPick?.includes(stPathB.image.hash),
    "Picking Path B must bring Path B to the front of the Canvas",
  );
  assert.equal(
    liveboard.store.getScreen(scrUpgrade.id).decision?.pickedStateId,
    stPathB.id,
    "Server store must persist human's picked option",
  );
  // Switch back to Path A for Split compare screenshot (also exercises switching picks cleanly!)
  await page.locator(`[data-state-rail="${scrUpgrade.id}"] [data-state-btn="${stProposed.id}"]`).click();
  await page
    .locator(`[data-state-rail="${scrUpgrade.id}"] [data-state-btn="${stProposed.id}"][data-state-picked="1"]`)
    .waitFor({ state: "visible", timeout: 4000 });
  await page.waitForTimeout(140);
  await page.screenshot({ path: join(shotsDir, "11-proposals-canvas.png") });

  // Click Compare -> opens Focus mode directly in Split diff view (unobstructed — note stays tucked behind icon button!)
  await page.locator(`[data-compare-btn="${scrUpgrade.id}"]`).click();
  await page.locator(`[data-liveboard-focus="${scrUpgrade.id}"]`).waitFor({ state: "visible" });
  await page.locator("[data-focus-compare-bar]").waitFor({ state: "visible" });
  await page.locator("[data-split-slider]").waitFor({ state: "visible" });
  assert.equal(
    await page.locator("[data-focus-proposal-summary]").count(),
    0,
    "Proposal summary note must not cover the artboard by default",
  );
  await page.waitForTimeout(140);
  await page.screenshot({ path: join(shotsDir, "12-proposals-focus-split.png") });

  // Clicking the Note icon opens the non-overlapping solid note popover cleanly, and clicking again closes it
  await page.locator("[data-focus-proposal-note-btn]").click();
  await page.locator("[data-focus-proposal-summary]").waitFor({ state: "visible" });
  await page.locator("[data-focus-proposal-note-btn]").click();
  await page.locator("[data-focus-proposal-summary]").waitFor({ state: "hidden" });

  // Drag the split slider handle right & test keyboard ArrowRight -> split percentage updates!
  const handleBox = await page.locator("[data-split-handle]").boundingBox();
  assert.ok(handleBox, "Split slider handle must have bounding box");
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 120, handleBox.y + handleBox.height / 2, { steps: 6 });
  await page.mouse.up();
  const splitAfterDrag = Number(await page.locator("[data-split-slider]").getAttribute("data-split-pct"));
  assert.ok(splitAfterDrag > 55, `Expected split slider to move right past 55%, got ${splitAfterDrag}%`);

  // Switch to Side by side compare mode and capture screenshot
  await page.locator('[data-compare-mode="side-by-side"]').click();
  await page.locator("[data-diff-side-by-side]").waitFor({ state: "visible" });
  await page.waitForTimeout(140);
  await page.screenshot({ path: join(shotsDir, "13-proposals-focus-sbs.png") });

  // Switch to After mode -> live interactive HTML iframe works!
  await page.locator('[data-compare-mode="after"]').click();
  const proposedFrame = page.frameLocator(`[data-liveboard-html-frame="${scrUpgrade.id}"]`);
  await proposedFrame.locator("#proposed-upgrade-btn").click();
  assert.equal(await proposedFrame.locator("#proposed-upgrade-btn").textContent(), "Upgrading…");

  // Switch to Before mode -> base image shows cleanly
  await page.locator('[data-compare-mode="before"]').click();
  await page.locator(`[data-liveboard-html-frame="${scrUpgrade.id}"]`).waitFor({ state: "hidden" });

  // Exit Focus back to Canvas via Esc
  await page.keyboard.press("Escape");
  await page.locator("[data-liveboard-canvas]").waitFor({ state: "visible" });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 16/17: Proposed changes (change/addition/removal), Canvas Compare action, Split drag slider, Side-by-side, and live HTML After verified");

  // 17. Settings popover, precision keycaps, and Show keyboard shortcuts toggle (persisted across reload)
  // Switch to dark mode first so we verify dark keycaps + Settings popover contrast!
  await page.locator("[data-theme-toggle]").click();
  await page.waitForTimeout(100);
  await page.locator("[data-settings-btn]").click();
  await page.locator("[data-settings-popover]").waitFor({ state: "visible" });
  await page.waitForTimeout(220);
  await page.screenshot({ path: join(shotsDir, "14-settings-keycaps-dark.png") });

  const kbdFirst = page.locator(".lb-tool-kbd").first();
  assert.equal(await kbdFirst.isVisible(), false, "Keyboard shortcut keycaps should be off by default");

  // Toggle Keyboard shortcuts ON -> keycaps appear immediately and persist across reload!
  await page.locator("[data-setting-shortcuts]").click();
  await page.waitForTimeout(180);
  assert.equal(await kbdFirst.isVisible(), true, "Toggling Keyboard shortcuts on must show keycaps");
  await page.keyboard.press("Escape");
  await page.locator("[data-settings-popover]").waitFor({ state: "hidden" });
  await page.screenshot({ path: join(shotsDir, "15-shortcuts-shown-dark.png") });

  // Reload page -> preference persists via localStorage in standalone host!
  await page.reload();
  await page.locator("[data-liveboard-canvas]").waitFor({ state: "visible" });
  assert.equal(
    await page.locator(".lb-tool-kbd").first().isVisible(),
    true,
    "Enabled keyboard shortcuts preference must persist across reload",
  );

  // Toggle back OFF cleanly
  await page.locator("[data-settings-btn]").click();
  await page.locator("[data-setting-shortcuts]").click();
  assert.equal(await page.locator(".lb-tool-kbd").first().isVisible(), false, "Toggling shortcuts back off hides keycaps");
  await page.keyboard.press("Escape");

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 17/18: Settings popover, precision keycaps, and persisted Show keyboard shortcuts toggle verified");

  // 18. Paper-inspired Agent Working Animations: cross-page HUD jump chip, Ghost Working Artboard (creating),
  //     Digital Dot-Matrix overlay (updating existing screen), and Ambient Agent Presence HUD (including deleting)
  // Right after Check 17's reload we are on Page 1 (pageMain) in Dark mode.
  // 18a. Agent starts creating a new screen on pageProto ("4 Interactive prototypes") via /slow (2600ms) ->
  //      Ambient Agent Presence HUD pops up on Page 1 with clickable "on 4 Interactive prototypes" jump chip!
  const creatingPromise = api(
    liveboard.url,
    "POST",
    `/api/liveboard/boards/${board.id}/screens/capture`,
    {
      pageId: pageProto.id,
      sectionTitle: "Release flow",
      title: "Live checkout",
      stateLabel: "Streaming",
      capture: { url: `${fixture.url}/slow?ms=2600`, viewport: { width: 1040, height: 680 } },
    },
  );
  await page
    .locator('[data-agent-presence-hud][data-agent-activity-kind="creating"]')
    .waitFor({ state: "visible", timeout: 4000 });
  const jumpChip = page.locator("[data-agent-presence-hud] .lb-agent-hud-jump");
  await jumpChip.waitFor({ state: "visible", timeout: 4000 });
  assert.ok((await jumpChip.textContent())?.includes("4 Interactive prototypes"), "HUD jump chip must name target page");

  // Click the jump chip to follow the agent to pageProto -> Ghost Working Artboard + Digital Dot-Matrix glow live in slot #3!
  await jumpChip.click();
  await page.locator("[data-ghost-artboard]").waitFor({ state: "visible", timeout: 4000 });
  await page.locator("[data-ghost-artboard] [data-agent-dot-matrix]").waitFor({ state: "visible", timeout: 4000 });
  await page.locator('[aria-label="Fit board"]').click();
  await page.waitForTimeout(340);
  await page.screenshot({ path: join(shotsDir, "16-agent-working-ghost-dark.png") });

  const { screen: scrSlow } = await creatingPromise;
  await page.locator(`[data-artboard="${scrSlow.id}"]`).waitFor({ state: "visible", timeout: 6000 });
  await page.locator("[data-ghost-artboard]").waitFor({ state: "hidden", timeout: 4000 });
  await page.locator("[data-agent-presence-hud]").waitFor({ state: "hidden", timeout: 4000 });

  // 18b. Switch to Light mode and recapture existing screen in place -> Digital Dot-Matrix drapes right over the live screen!
  await page.locator("[data-theme-toggle]").click();
  await page.locator('[aria-label="Fit board"]').click();
  await page.waitForTimeout(340);

  const updatingPromise = api(liveboard.url, "POST", `/api/liveboard/screens/${scrSlow.id}/recapture`);
  await page
    .locator(`[data-artboard-frame="${scrSlow.id}"] [data-agent-dot-matrix]`)
    .waitFor({ state: "visible", timeout: 4000 });
  await page
    .locator('[data-agent-presence-hud][data-agent-activity-kind="updating"]')
    .waitFor({ state: "visible", timeout: 4000 });
  await page.waitForTimeout(260);
  await page.screenshot({ path: join(shotsDir, "17-agent-working-overlay-light.png") });

  await updatingPromise;
  await page
    .locator(`[data-artboard-frame="${scrSlow.id}"] [data-agent-dot-matrix]`)
    .waitFor({ state: "hidden", timeout: 6000 });

  // 18c. Delete the screen -> HUD pulses "deleting", screen leaves canvas, and collapsed Deleted panel appears in sidebar!
  await api(liveboard.url, "DELETE", `/api/liveboard/screens/${scrSlow.id}`);
  await page
    .locator('[data-agent-presence-hud][data-agent-activity-kind="deleting"]')
    .waitFor({ state: "visible", timeout: 4000 });
  await page.locator(`[data-artboard="${scrSlow.id}"]`).waitFor({ state: "hidden", timeout: 4000 });

  // Collapsed by default under the active page!
  const deletedToggle = page.locator(`[data-deleted-toggle="${pageProto.id}"]`);
  await deletedToggle.waitFor({ state: "visible", timeout: 4000 });
  assert.equal(
    await page.locator(`[data-deleted-list="${pageProto.id}"]`).count(),
    0,
    "Deleted screens panel must be collapsed by default",
  );

  // Expand Deleted panel -> shows Live checkout with 1-click Restore button!
  await deletedToggle.click();
  await page.locator(`[data-deleted-screen="${scrSlow.id}"]`).waitFor({ state: "visible", timeout: 4000 });
  await page.screenshot({ path: join(shotsDir, "21-deleted-screens-sidebar.png") });

  // Restore it cleanly right back onto the canvas, then delete again so Check 19 starts cleanly
  await page.locator(`[data-restore-screen="${scrSlow.id}"]`).click();
  await page.locator(`[data-artboard="${scrSlow.id}"]`).waitFor({ state: "visible", timeout: 4000 });
  await page.locator(`[data-deleted-panel="${pageProto.id}"]`).waitFor({ state: "hidden", timeout: 4000 });
  await api(liveboard.url, "DELETE", `/api/liveboard/screens/${scrSlow.id}`);
  await page.locator(`[data-artboard="${scrSlow.id}"]`).waitFor({ state: "hidden", timeout: 4000 });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 18/19: Cross-page HUD jump, Ghost Working Artboard, Digital Dot-Matrix overlay, delete & collapsible restore verified");

  // 19. Agent replies with agent icons, left-sidebar unread badges, and right-side Comments panel jump-to-bubble
  // Right now we are on pageProto ("4 Interactive prototypes") in Light mode; switch to Dark mode.
  await page.locator("[data-theme-toggle]").click();
  await page.waitForTimeout(160);

  // Have Claude reply on an open annotation living on Page 1 (pageMain) while user is on Page 4!
  const annsNow = await api(liveboard.url, "GET", `/api/liveboard/boards/${board.id}/annotations?status=open`);
  const annOnMain = annsNow.annotations.find((a) => a.screenId === scrPlan.id);
  assert.ok(annOnMain, "Expected an open annotation on Launch Plan (Page 1)");
  await api(liveboard.url, "POST", `/api/liveboard/annotations/${annOnMain.id}/replies`, {
    author: "Claude",
    body: "Updated the spacing above the Share button to 16px and verified both light & dark themes.",
  });

  // Left sidebar lights up Page 1 with unread badge AND top-right HUD comments toggle shows unread count live over SSE!
  await page.locator(`[data-page-unread="${pageMain.id}"]`).waitFor({ state: "visible", timeout: 4000 });
  await page.locator("[data-hud-unread-count]").waitFor({ state: "visible", timeout: 4000 });

  // Open the right-side Comments panel -> unread reply sits at the top with Claude's icon!
  await page.locator("[data-comments-toggle]").click();
  await page.locator("[data-comments-panel]").waitFor({ state: "visible" });
  const unreadCard = page.locator(`[data-comment-item="${annOnMain.id}"][data-comment-unread="1"]`);
  await unreadCard.waitFor({ state: "visible", timeout: 4000 });
  await unreadCard.locator('[data-reply-agent-icon="claude"]').waitFor({ state: "visible" });
  await page.waitForTimeout(220);
  await page.screenshot({ path: join(shotsDir, "19-comments-panel-unread-dark.png") });

  // Click the comment item -> switches to Page 1, glides to Launch Plan, opens that exact bubble with Claude's icon, and marks read!
  await unreadCard.click();
  await page.locator(`[data-bubble-card="${annOnMain.id}"]`).waitFor({ state: "visible", timeout: 4000 });
  await page
    .locator(`[data-bubble-card="${annOnMain.id}"] [data-reply-agent-icon="claude"]`)
    .waitFor({ state: "visible" });
  await page.waitForTimeout(340);
  assert.equal(
    await page.locator(`[data-page-unread="${pageMain.id}"]`).count(),
    0,
    "Opening the unread agent reply must clear Page 1's unread sidebar badge",
  );
  await page.screenshot({ path: join(shotsDir, "20-comments-jumped-bubble-dark.png") });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 19/20: Right-side Comments panel, Claude reply icon, sidebar unread badge, and cross-page jump-to-bubble verified");

  // 20. Multi-board Figma-style Boards Hub + top-left Board Switcher + create/rename/archive/restore
  // First seed a second board with a live screen so the Hub shows a rich multi-board grid with real thumbnails!
  const { board: secondBoard } = await api(liveboard.url, "POST", "/api/liveboard/boards", {
    name: "Design System",
    description: "Tokens, buttons & cards",
  });
  await api(liveboard.url, "POST", `/api/liveboard/boards/${secondBoard.id}/screens/html`, {
    pageTitle: "Components",
    sectionTitle: "Primitives",
    title: "Buttons & Badges",
    width: 960,
    height: 600,
    html: `<!doctype html><html><body style="margin:0;padding:36px;font-family:-apple-system,sans-serif;background:#ffffff;color:#111318"><h1 style="margin:0 0 18px;font-size:28px">Design System · Primitives</h1><div style="display:flex;gap:12px"><button style="padding:10px 18px;border-radius:8px;border:0;background:#3b63f6;color:#fff;font-weight:600">Primary</button><button style="padding:10px 18px;border-radius:8px;border:1px solid #d1d5db;background:#fff;font-weight:600">Secondary</button><button style="padding:10px 18px;border-radius:8px;border:1px solid #f59e0b;background:#fef6e7;color:#9a5204;font-weight:600">Proposed</button></div></body></html>`,
  });

  // Close the comments panel, open the top-left Figma-style Board Switcher popover, and capture a screenshot!
  await page.locator("[data-comments-toggle]").click();
  await page.locator("[data-board-switcher-btn]").click();
  await page.locator("[data-board-switcher-popover]").waitFor({ state: "visible" });
  await page.locator(`[data-switcher-board="${secondBoard.id}"]`).waitFor({ state: "visible" });
  await page.waitForTimeout(160);
  await page.screenshot({ path: join(shotsDir, "22-board-switcher-dark.png") });

  // Jump to the Figma-style Boards Hub via "All boards" in the switcher
  await page.locator("[data-switcher-all-boards-btn]").click();
  await page.locator("[data-boards-hub]").waitFor({ state: "visible" });
  await page.locator(`[data-board-card="${board.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-board-card="${secondBoard.id}"]`).waitFor({ state: "visible" });
  assert.ok(page.url().includes("view=boards"), `URL must reflect Boards Hub view, got ${page.url()}`);
  await page.waitForTimeout(240);
  await page.screenshot({ path: join(shotsDir, "23-boards-hub-dark.png") });

  // Switch to light mode in the Hub and capture a light-mode Hub screenshot too!
  await page.locator("[data-theme-toggle]").click();
  await page.waitForTimeout(160);
  await page.screenshot({ path: join(shotsDir, "24-boards-hub-light.png") });

  // Create a 3rd board right from the Hub's "+ New board" button -> opens straight onto its canvas!
  await page.locator("[data-hub-new-board-btn]").click();
  await page.locator("[data-create-board-modal]").waitFor({ state: "visible" });
  await page.locator("[data-create-board-name]").fill("Marketing Site");
  await page.locator("[data-create-board-desc]").fill("Landing & pricing pages");
  await page.locator("[data-create-board-submit]").click();
  await page.locator("[data-liveboard-canvas]").waitFor({ state: "visible" });
  assert.equal(await page.locator("[data-board-name]").textContent(), "Marketing Site");

  // Return to Hub via the top-left Home icon, archive "Marketing Site", verify it moves to Archived, and restore it!
  await page.locator("[data-boards-home-btn]").click();
  await page.locator("[data-boards-hub]").waitFor({ state: "visible" });
  const boardsAfterCreate = await api(liveboard.url, "GET", "/api/liveboard/boards");
  const marketingBoard = boardsAfterCreate.boards.find((b) => b.name === "Marketing Site");
  assert.ok(marketingBoard, "Newly created Marketing Site board must exist on server");

  await page.locator(`[data-board-card-menu-btn="${marketingBoard.id}"]`).click();
  await page.locator("[data-board-menu-archive]").click();
  await page.locator(`[data-board-card="${marketingBoard.id}"]`).waitFor({ state: "hidden" });

  await page.locator('[data-hub-filter="archived"]').click();
  await page.locator(`[data-board-card="${marketingBoard.id}"]`).waitFor({ state: "visible" });
  await page.locator(`[data-restore-board-btn="${marketingBoard.id}"]`).click();
  await page.locator(`[data-board-card="${marketingBoard.id}"]`).waitFor({ state: "hidden" });

  // Back to Recents -> open Design System board cleanly!
  await page.locator('[data-hub-filter="recents"]').click();
  await page.locator(`[data-board-card="${secondBoard.id}"] .lb-board-card-thumb`).click();
  await page.locator("[data-liveboard-canvas]").waitFor({ state: "visible" });
  assert.equal(await page.locator("[data-board-name]").textContent(), "Design System");

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("PASS 20/20: Multi-board Figma-style Boards Hub, Board Switcher, live previews, create/archive/restore verified");

  await context.close();
  console.log(`\nALL 20/20 E2E CHECKS PASSED. Screenshots written to ${shotsDir}`);
} finally {
  await browser.close();
  await liveboard.close();
  await fixture.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(fakeMcpHome, { recursive: true, force: true });
}
