import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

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

async function main(): Promise<void> {
  const port = 4189;
  const url = `http://127.0.0.1:${port}/`;
  const screenshotPath = process.env.BLUEPLATE_SCREENSHOT;
  const menuScreenshotPath = process.env.BLUEPLATE_MENU_SCREENSHOT;

  const viteBin = fs.existsSync('node_modules/.bin/vite') ? 'node_modules/.bin/vite' : 'npx';
  const viteArgs =
    viteBin === 'npx'
      ? ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort']
      : ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'];

  const server = spawn(viteBin, viteArgs, {
    stdio: 'ignore',
    detached: true,
  });

  try {
    await waitForServer(url);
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
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('dialog#blueplate-menu[open]', { timeout: 10_000 });

      // Verify Controller & DualSense Lab tab renders cleanly inside native <dialog>
      await page.click('button[data-menu-tab="controller"]');
      await page.waitForSelector('button[data-demo-cue="spinfusor"]', { timeout: 5000 });
      await page.click('button[data-menu-tab="loadout"]');

      // Verify class switching inside native <dialog>
      await page.click('button[data-class="heavy"]');
      await page.click('button[data-class="light"]');
      await page.click('button[data-pack="downjet"]');
      if (menuScreenshotPath) {
        await page.screenshot({ path: menuScreenshotPath });
      }

      // Click DROP IN & SKI to close modal and enter live 3D arena
      await page.click('button.btn.primary[value="deploy"]');
      await page.waitForTimeout(350);

      const state1 = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (!state1 || state1.menuOpen) {
        throw new Error(`Expected menu closed after deploy, got ${JSON.stringify(state1)}`);
      }
      if (state1.playerCount !== 10) {
        throw new Error(`Expected 10 players in 5v5 CTF, got ${state1.playerCount}`);
      }

      // Verify independent Right-Stick camera manipulation via mocked DualSense Gamepad!
      await page.evaluate(`(() => {
        const fakeButtons = Array.from({ length: 18 }, (_, i) => ({
          pressed: i === 4,
          touched: i === 4,
          value: i === 4 ? 1 : 0,
        }));
        const fakePad = {
          id: 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c)',
          index: 0,
          connected: true,
          mapping: 'standard',
          axes: [0, -0.9, 0.85, -0.45],
          buttons: fakeButtons,
          timestamp: performance.now(),
        };
        Object.defineProperty(navigator, 'getGamepads', {
          configurable: true,
          value: function () { return [fakePad]; },
        });
      })()`);
      await page.waitForTimeout(700);

      const gpState = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (!gpState?.usingGamepad) {
        throw new Error(`Expected controller activation, got ${JSON.stringify(gpState)}`);
      }
      if (
        Math.abs(gpState.yaw - state1.yaw) < 0.12 ||
        Math.abs(gpState.pitch - state1.pitch) < 0.03
      ) {
        throw new Error(
          `Independent Right-Stick camera did not rotate! before=(${state1.yaw.toFixed(2)},${state1.pitch.toFixed(2)}) after=(${gpState.yaw.toFixed(2)},${gpState.pitch.toFixed(2)})`,
        );
      }

      // Release virtual gamepad back to neutral before VGS & screenshot
      await page.evaluate(`(() => {
        Object.defineProperty(navigator, 'getGamepads', {
          configurable: true,
          value: function () { return []; },
        });
      })()`);

      // Trigger VGS "Shazbot!" and hold Space + W to ski downhill
      await page.evaluate(() => window.__BLUEPLATE__?.triggerVgsShazbot());
      await page.keyboard.down('Space');
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(1400);
      await page.keyboard.up('KeyW');
      await page.keyboard.up('Space');

      const state2 = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      const vgsText = await page.locator('#bp-vgs-feed').innerText();
      if (!vgsText.includes('Shazbot!')) {
        throw new Error(`VGS Shazbot callout missing from HUD feed: "${vgsText}"`);
      }
      if (!state2 || state2.tick <= state1.tick) {
        throw new Error(`Simulation ticks did not advance (${state1.tick} -> ${state2?.tick})`);
      }

      // Verify canvas actually rendered WebGL scene (non-zero bounding box)
      const canvasBox = await page.locator('#game-canvas').boundingBox();
      if (!canvasBox || canvasBox.width < 1000 || canvasBox.height < 600) {
        throw new Error(`Unexpected canvas dimensions: ${JSON.stringify(canvasBox)}`);
      }

      if (screenshotPath) {
        await page.screenshot({ path: screenshotPath });
      }

      if (errors.length > 0) {
        throw new Error(`Browser emitted errors:\n${errors.join('\n')}`);
      }

      console.log(
        `✓ Live Chromium E2E passed! ticks=${state2.tick}, speed=${state2.speedKmh} km/h (top ${state2.topSpeedKmh} km/h), players=${state2.playerCount}, VGS="Shazbot!"`,
      );
    } finally {
      await browser.close();
    }
  } finally {
    if (server.pid) {
      try {
        process.kill(-server.pid, 'SIGTERM');
      } catch {
        server.kill('SIGTERM');
      }
    }
    server.unref();
  }
}

void main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
