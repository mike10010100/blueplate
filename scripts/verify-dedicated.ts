import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { BlueplateDedicatedServer } from '../server/dedicatedServer';

function findBrowserExecutable(): string | undefined {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return undefined;
}

async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

async function waitFrames(page: Page, count = 4): Promise<void> {
  await page.evaluate(`new Promise((resolve) => {
    let rem = ${count};
    function step() {
      rem -= 1;
      if (rem <= 0) resolve(undefined);
      else requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  })`);
}

async function main(): Promise<void> {
  const previewPort = 4192;
  const previewUrl = `http://127.0.0.1:${previewPort}/`;
  const shotDir = process.env.BLUEPLATE_SHOT_DIR;
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

  // 1. Start a LIVE 120 Hz 16v16 (32-player) Dedicated WebSocket Server!
  const dedicated = new BlueplateDedicatedServer({
    port: 0,
    host: '127.0.0.1',
    title: 'BLUEPLATE 16v16 Live Verification',
    mode: 'ctf',
    mapId: 'katabatic-spire',
    botsPerTeam: 16,
    basePlayEnabled: true,
    snapshotHz: 30,
  });
  await dedicated.start();
  const wsUrl = dedicated.getWsUrl();

  const viteBin = fs.existsSync('node_modules/.bin/vite') ? 'node_modules/.bin/vite' : 'npx';
  const viteArgs =
    viteBin === 'npx'
      ? ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort']
      : ['preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'];

  const previewServer = spawn(viteBin, viteArgs, {
    stdio: 'ignore',
    detached: true,
  });

  try {
    await waitForServer(previewUrl);
    const executablePath = findBrowserExecutable();
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
      ],
    });

    try {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();

      const errors: string[] = [];
      page.on('pageerror', (e) => {
        console.error('[pageerror]', e.message);
        errors.push(`pageerror: ${e.message}`);
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          console.error('[console.error]', msg.text());
          errors.push(`console.error: ${msg.text()}`);
        }
      });

      await page.goto(previewUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('dialog#blueplate-menu[open]', { timeout: 10_000 });

      // 2. Equip a Sovereign ATProto Tribe [SHAZ] tag in the ATPROTO tab!
      await page.click('[data-focus-id="tab-atproto"]');
      await page.waitForSelector('#bp-tribe-tag', { timeout: 5000 });
      await page.fill('#bp-tribe-tag', 'SHAZ');
      await page.fill('#bp-tribe-name', 'Shazbot Vanguard');
      await page.fill('#bp-tribe-motto', 'Blue plates & 16v16 CTF mayhem!');
      await page.click('[data-tribe-emblem="wings"]');
      await page.click('[data-tribe-equip]');
      await page.waitForTimeout(150);

      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-tribes.png') });
      }

      // 3. Connect directly to the live 16v16 Dedicated Server via the MULTIPLAYER tab!
      await page.click('[data-focus-id="tab-multiplayer"]');
      await page.waitForSelector('#bp-mp-ws-in', { timeout: 5000 });
      await page.fill('#bp-mp-ws-in', wsUrl);
      await page.click('[data-mp-join-ws]');

      // Wait for real WebSocket jip_init & 32-player roster sync!
      await page.waitForFunction(
        () => {
          const st = window.__BLUEPLATE__?.getState();
          return Boolean(st?.net.isDedicated && st.playerCount === 32);
        },
        undefined,
        { timeout: 10_000 },
      );

      // Drop into the live 32-player 16v16 battlefield!
      await page.click('[data-focus-id="btn-deploy"]');
      await waitFrames(page, 6);

      const beforePos = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (beforePos?.playerCount !== 32 || !beforePos.humanHandle.startsWith('[SHAZ]')) {
        throw new Error(`Expected 32P [SHAZ] dedicated spawn, got ${JSON.stringify(beforePos)}`);
      }

      // Ski forward with keyboard input + trigger VGS Shazbot!
      await page.keyboard.down('KeyW');
      await page.keyboard.down('KeyZ');
      await waitFrames(page, 18);
      await page.keyboard.up('KeyZ');
      await page.keyboard.up('KeyW');
      await page.evaluate(() => window.__BLUEPLATE__?.triggerVgsShazbot());
      await waitFrames(page, 6);

      const afterPos = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      const netPill = await page.locator('#bp-net-pill').innerText();
      const health = dedicated.getHealth();

      const movedM = Math.hypot(
        (afterPos?.pos.x ?? 0) - beforePos.pos.x,
        (afterPos?.pos.z ?? 0) - beforePos.pos.z,
      );

      if (movedM < 3 || !netPill.includes('DEDICATED 16v16') || health.humans !== 1) {
        throw new Error(
          `Dedicated 16v16 E2E check failed: moved=${movedM.toFixed(1)}m pill="${netPill}" health=${JSON.stringify(health)}`,
        );
      }

      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-dedicated-16v16.png') });
      }

      if (errors.length > 0) {
        throw new Error(`Browser emitted errors:\n${errors.join('\n')}`);
      }

      console.log(
        `✓ Live 16v16 Dedicated Server ↔ Chromium E2E PASSED! players=${afterPos?.playerCount} (16v16), handle="${afterPos?.humanHandle}", moved=${movedM.toFixed(1)}m, pill="${netPill}", serverTick=${health.tick}`,
      );
    } finally {
      await browser.close();
    }
  } finally {
    await dedicated.stop();
    if (previewServer.pid) {
      try {
        process.kill(-previewServer.pid, 'SIGTERM');
      } catch {
        previewServer.kill('SIGTERM');
      }
    }
    previewServer.unref();
  }
}

void main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
