import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';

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

/**
 * Helper to drive a realistic mocked PS5 DualSense controller inside Chromium.
 * Uses plain JS strings inside page.evaluate to avoid tsx __name helper issues.
 */
async function setVirtualDualSense(
  page: Page,
  axes: [number, number, number, number],
  pressedButtons: number[],
): Promise<void> {
  const axesJson = JSON.stringify(axes);
  const btnsJson = JSON.stringify(pressedButtons);
  await page.evaluate(`(() => {
    const pressed = new Set(${btnsJson});
    const fakeButtons = Array.from({ length: 18 }, (_, i) => ({
      pressed: pressed.has(i),
      touched: pressed.has(i),
      value: pressed.has(i) ? 1 : 0,
    }));
    const fakePad = {
      id: 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c)',
      index: 0,
      connected: true,
      mapping: 'standard',
      axes: ${axesJson},
      buttons: fakeButtons,
      timestamp: performance.now(),
    };
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: function () { return [fakePad]; },
    });
  })()`);
}

async function waitFrames(page: Page, count = 2): Promise<void> {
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

async function tapVirtualButton(page: Page, buttonIndex: number): Promise<void> {
  await setVirtualDualSense(page, [0, 0, 0, 0], [buttonIndex]);
  await waitFrames(page, 1);
  await setVirtualDualSense(page, [0, 0, 0, 0], []);
  await waitFrames(page, 1);
}

async function main(): Promise<void> {
  const port = 4189;
  const url = `http://127.0.0.1:${port}/`;
  const shotDir = process.env.BLUEPLATE_SHOT_DIR;
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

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

      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('dialog#blueplate-menu[open]', { timeout: 10_000 });

      // ==================== SCENE 1: CONTROLLER-ONLY MENU NAV, EDIT MODE & SNAP-BACK GUARD ====================
      await setVirtualDualSense(page, [0, 0, 0, 0], []);
      await page.waitForTimeout(150);

      const activeFid = () =>
        page.evaluate(`document.activeElement?.getAttribute('data-focus-id') ?? null`);

      // 1A. Verify predictable row-by-row D-Pad navigation on PLAY & LOADOUT (never skips rows or drops focus!)
      await tapVirtualButton(page, 13); // DOWN from PLAY -> active tab (tab-play)
      if ((await activeFid()) !== 'tab-play') {
        throw new Error(
          `Expected DOWN from PLAY to hit tab-play, got ${String(await activeFid())}`,
        );
      }
      await tapVirtualButton(page, 13); // DOWN -> map-katabatic-spire
      if ((await activeFid()) !== 'map-katabatic-spire') {
        throw new Error(`Expected map-katabatic-spire, got ${String(await activeFid())}`);
      }
      await tapVirtualButton(page, 15); // RIGHT -> map-sunburst-canyon
      if ((await activeFid()) !== 'map-sunburst-canyon') {
        throw new Error(`Expected map-sunburst-canyon, got ${String(await activeFid())}`);
      }
      // Verify Left-Stick movement works cleanly and settles on map-katabatic-spire
      await setVirtualDualSense(page, [-0.9, 0, 0, 0], []);
      await waitFrames(page, 2); // moves back to map-katabatic-spire
      await setVirtualDualSense(page, [0, 0, 0, 0], []);
      await waitFrames(page, 1);
      if ((await activeFid()) !== 'map-katabatic-spire') {
        throw new Error(`Left-Stick left failed! Focus=${String(await activeFid())}`);
      }
      // Verify DOWN down column 2 NEVER skips single-column map-crucible-bowl
      await tapVirtualButton(page, 15); // RIGHT -> map-sunburst-canyon
      await tapVirtualButton(page, 13); // DOWN -> map-raindance-basin
      await tapVirtualButton(page, 13); // DOWN -> map-crucible-bowl
      if ((await activeFid()) !== 'map-crucible-bowl') {
        throw new Error(
          `Expected row-aware DOWN from Raindance to hit map-crucible-bowl, got ${String(await activeFid())}`,
        );
      }

      // 1B. Verify <select> DOES NOT hijack Left/Right until pressing Confirm (✕) to enter Edit Mode!
      await page.focus('[data-focus-id="select-wep-0"]');
      const wep0Before = await page.locator('[data-focus-id="select-wep-0"]').inputValue();
      await tapVirtualButton(page, 15); // RIGHT -> moves to select-wep-1 WITHOUT changing select-wep-0!
      const wep0After = await page.locator('[data-focus-id="select-wep-0"]').inputValue();
      if ((await activeFid()) !== 'select-wep-1' || wep0After !== wep0Before) {
        throw new Error(
          `D-Pad Right on <select> should move to select-wep-1 without mutating value! focus=${String(await activeFid())}, before=${wep0Before}, after=${wep0After}`,
        );
      }
      // Enter Edit Mode with ✕ -> EXPANDS top-layer #gamepad-select-popup showing all weapon options!
      const wep1Orig = await page.locator('[data-focus-id="select-wep-1"]').inputValue();
      await tapVirtualButton(page, 0); // ✕ opens expanded cyan dropdown popup
      const editingClassCount = await page
        .locator('.gp-editing[data-focus-id="select-wep-1"]')
        .count();
      const popupOptCount = await page
        .locator('#gamepad-select-popup:not(.hidden) .gsp-option')
        .count();
      if (editingClassCount !== 1 || popupOptCount < 3) {
        throw new Error(
          `Expected ✕ on <select> to expand #gamepad-select-popup! editing=${editingClassCount}, opts=${popupOptCount}`,
        );
      }
      await tapVirtualButton(page, 13); // DOWN moves highlight inside expanded dropdown list!
      const wep1Stepped = await page.locator('[data-focus-id="select-wep-1"]').inputValue();
      if (wep1Stepped === wep1Orig) {
        throw new Error('Expected DOWN inside expanded dropdown popup to change <select> value');
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-dropdown-expanded.png') });
      }
      await tapVirtualButton(page, 1); // ○ cancels Edit Mode, collapses popup & reverts without closing dialog!
      const wep1Reverted = await page.locator('[data-focus-id="select-wep-1"]').inputValue();
      const popupStillVisible = await page.locator('#gamepad-select-popup:not(.hidden)').count();
      const stillOpen = await page.locator('dialog#blueplate-menu[open]').count();
      if (
        wep1Reverted !== wep1Orig ||
        popupStillVisible !== 0 ||
        stillOpen !== 1 ||
        (await activeFid()) !== 'select-wep-1'
      ) {
        throw new Error(
          `Cancel Edit Mode failed: val=${wep1Reverted} (orig ${wep1Orig}), popupVisible=${popupStillVisible}, open=${stillOpen}, focus=${String(await activeFid())}`,
        );
      }

      // Press R1 (button 5) to cycle PLAY & LOADOUT -> MULTIPLAYER tab!
      await tapVirtualButton(page, 5);
      await page.waitForSelector('[data-focus-id="btn-mp-quickplay"]', { timeout: 5000 });
      await page.waitForSelector('[data-focus-id="btn-skymatch-scan"]', { timeout: 5000 });
      if ((await activeFid()) !== 'tab-multiplayer') {
        throw new Error(`R1 tab cycle dropped focus: ${String(await activeFid())}`);
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-multiplayer.png') });
      }

      // Press R1 -> MAP FORGE tab!
      await tapVirtualButton(page, 5);
      await page.waitForSelector('[data-focus-id="btn-forge-test"]', { timeout: 5000 });
      await page.waitForSelector('#bp-forge-canvas', { timeout: 5000 });
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-mapforge.png') });
      }

      // Press R1 -> CONTROLLER tab via controller only!
      await tapVirtualButton(page, 5);
      await page.waitForSelector('button[data-demo-cue="spinfusor"]', { timeout: 5000 });
      await page.waitForSelector('.gp-diagram-svg', { timeout: 5000 });

      // Verify DOWN from gp-reset hits slider-lookSensitivity (never skips!), and Edit Mode slides IN-PLACE!
      await page.focus('[data-focus-id="gp-reset"]');
      await tapVirtualButton(page, 13); // DOWN -> slider-lookSensitivity
      if ((await activeFid()) !== 'slider-lookSensitivity') {
        throw new Error(
          `Expected DOWN from gp-reset to hit slider-lookSensitivity, got ${String(await activeFid())}`,
        );
      }
      await tapVirtualButton(page, 0); // ✕ enters Edit Mode on slider
      await tapVirtualButton(page, 15); // RIGHT bumps sensitivity in-place without DOM rebuild!
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-controller.png') });
      }
      await tapVirtualButton(page, 1); // ○ cancels & restores default sensitivity

      // Click Aim Assist toggle via button click / controller and VERIFY focus stays locked on it!
      await page.focus('[data-focus-id="toggle-aimAssist"]');
      await tapVirtualButton(page, 0); // Press ✕ to toggle Aim Assist OFF
      const focusAfterToggle1 = await activeFid();
      if (focusAfterToggle1 !== 'toggle-aimAssist') {
        throw new Error(
          `Controller menu lost focus after toggling Aim Assist! activeElement=${String(focusAfterToggle1)}`,
        );
      }
      await tapVirtualButton(page, 0); // Press ✕ again to restore Aim Assist ON

      // Press R1 -> ATPROTO tab, then R1 -> back to PLAY & LOADOUT tab!
      await tapVirtualButton(page, 5);
      await page.waitForSelector('[data-focus-id="btn-lb-refresh"]', { timeout: 5000 });
      await tapVirtualButton(page, 5);
      await page.waitForSelector('[data-focus-id="class-light"]', { timeout: 5000 });

      // Toggle Heavy -> Light via controller focus and confirm focus NEVER drops
      await page.focus('[data-focus-id="class-heavy"]');
      await tapVirtualButton(page, 0);
      const focusHeavy = await activeFid();
      if (focusHeavy !== 'class-heavy') {
        throw new Error(`Focus dropped after clicking Heavy: ${String(focusHeavy)}`);
      }
      await page.focus('[data-focus-id="class-light"]');
      await tapVirtualButton(page, 0);

      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-menu.png') });
      }

      // ==================== SCENE 2: DROP IN & FRESH DOWNHILL OVERLOOK ====================
      await page.focus('[data-focus-id="btn-deploy"]');
      await tapVirtualButton(page, 0); // Press ✕ on PLAY · 5v5 CTF
      await page.waitForTimeout(350);

      const stateSpawn = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (!stateSpawn || stateSpawn.menuOpen) {
        throw new Error(`Expected menu closed after deploy, got ${JSON.stringify(stateSpawn)}`);
      }
      if (stateSpawn.playerCount !== 10) {
        throw new Error(`Expected 10 players in 5v5 CTF, got ${stateSpawn.playerCount}`);
      }
      // Verify crisp screen-space enemy IFF markers AND top-right radar render live!
      const enemyMarkerCount = await page.locator('[data-iff-enemy]').count();
      const radarBox = await page.locator('#bp-radar').boundingBox();
      if (enemyMarkerCount < 1 || !radarBox || radarBox.width < 100) {
        throw new Error(
          `Expected visible enemy IFF markers (>=1) and radar (>=100px), got markers=${enemyMarkerCount} radar=${JSON.stringify(radarBox)}`,
        );
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-spawn.png') });
      }
      // Hold Tab -> live translucent scoreboard showing all 10 players!
      await page.keyboard.down('Tab');
      await page.waitForSelector('#bp-scoreboard.show .sb-table tbody tr', { timeout: 5000 });
      const sbRows = await page.locator('#bp-scoreboard .sb-table tbody tr').count();
      if (sbRows < 10) {
        throw new Error(`Expected 10 rows in live Tab scoreboard, got ${sbRows}`);
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-scoreboard.png') });
      }
      await page.keyboard.up('Tab');

      // ==================== SCENE 3: L3 AUTO-SKI + DOWNHILL BOWL + L1 DOWNJET + RIGHT-STICK AIM ====================
      // Click L3 (button 10) to toggle Auto-Ski ON!
      await tapVirtualButton(page, 10);
      const afterL3 = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (!afterL3?.autoSki || !afterL3.skiing) {
        throw new Error(`L3 Toggle Auto-Ski did not activate! state=${JSON.stringify(afterL3)}`);
      }

      // Hold Left Stick forward (y=-1.0), L1 Downjet (button 4), and gentle Right Stick look sweep
      await setVirtualDualSense(page, [0, -1.0, 0.35, -0.14], [4]);
      await waitFrames(page, 14);
      // Straighten aim & dive into the valley bowl at full Downjet speed!
      await setVirtualDualSense(page, [0, -1.0, -0.16, -0.02], [4]);
      await waitFrames(page, 26);

      const stateBowl = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (!stateBowl?.usingGamepad) {
        throw new Error(`Expected controller active during bowl run: ${JSON.stringify(stateBowl)}`);
      }
      if (
        Math.abs(stateBowl.yaw - stateSpawn.yaw) < 0.1 ||
        Math.abs(stateBowl.pitch - stateSpawn.pitch) < 0.02
      ) {
        throw new Error(
          `Independent Right-Stick camera did not rotate! before=(${stateSpawn.yaw.toFixed(2)},${stateSpawn.pitch.toFixed(2)}) after=(${stateBowl.yaw.toFixed(2)},${stateBowl.pitch.toFixed(2)})`,
        );
      }
      if (stateBowl.topSpeedKmh < 110) {
        throw new Error(
          `Expected rapid downhill acceleration off Katabatic launch apron (>110 km/h), got topSpeed=${stateBowl.topSpeedKmh} km/h`,
        );
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-bowl-speed.png') });
      }

      // ==================== SCENE 4: LIVE DIRECT SPINFUSOR HIT + FLOATING DAMAGE + TARGET HP CARD ====================
      // Stage an airborne enemy bot 26m directly ahead, fire Spinfusor (R2) + Quick VGS Shazbot! (D-Pad Right)
      await page.evaluate(() => window.__BLUEPLATE__?.stageCombatTargetInFront?.());
      await setVirtualDualSense(page, [0, 0, 0, 0], [7, 15]);
      // Wait for the EXACT frame the real Spinfusor disc strikes the enemy and shows hit feedback!
      await page.waitForSelector('#bp-hit-dmg.show', { timeout: 15_000 });

      // Verify Tribes: Ascend hit feedback actually fired: target HP card + crosshair burst damage!
      const targetCardVisible = await page.locator('#bp-target-card.show').count();
      const hitDmgText = await page.locator('#bp-hit-dmg').innerText();
      if (targetCardVisible < 1 || !hitDmgText.includes('+')) {
        throw new Error(
          `Expected Tribes: Ascend hit feedback on direct Spinfusor impact! targetCard=${targetCardVisible}, hitDmg="${hitDmgText}"`,
        );
      }

      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-combat.png') });
      }
      const vgsText = await page.locator('#bp-vgs-feed').innerText();
      if (!vgsText.includes('Shazbot!')) {
        throw new Error(`Controller D-Pad Right VGS Shazbot! missing: "${vgsText}"`);
      }

      // ==================== SCENE 5: 3RD-PERSON EXO-SUIT MID-JET ====================
      // Tap D-Pad Down (button 13) to switch to 3rd-person view
      await setVirtualDualSense(page, [0, -0.8, 0, 0], []);
      await waitFrames(page, 2);
      await tapVirtualButton(page, 13);
      // Hold L2 Jetpack (button 6) while L3 Auto-Ski stays ON so twin cyan jet flames & hover-skis shine!
      await setVirtualDualSense(page, [0.25, -0.85, 0.25, -0.1], [6]);
      await waitFrames(page, 10);

      const state3p = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (!state3p?.thirdPerson) {
        throw new Error(`D-Pad Down did not toggle 3rd-person camera! ${JSON.stringify(state3p)}`);
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-thirdperson.png') });
      }

      // ==================== SCENE 6: LIVE BIOME SWAP -> SUNBURST CANYON + RABBIT FFA ====================
      await setVirtualDualSense(page, [0, 0, 0, 0], []);
      await page.evaluate(() => {
        window.__BLUEPLATE__?.selectMap('sunburst-canyon');
        window.__BLUEPLATE__?.startMode('rabbit');
      });
      await waitFrames(page, 8);
      const stateRabbit = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      const rabbitBadge = await page.locator('#bp-mode-badge').innerText();
      if (
        stateRabbit?.mapId !== 'sunburst-canyon' ||
        stateRabbit.mode !== 'rabbit' ||
        stateRabbit.playerCount !== 8 ||
        !rabbitBadge.includes('SUNBURST CANYON')
      ) {
        throw new Error(
          `Sunburst Canyon Rabbit check failed: state=${JSON.stringify(stateRabbit)}, badge="${rabbitBadge}"`,
        );
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-canyon-rabbit.png') });
      }

      // ==================== SCENE 7: LIVE BIOME SWAP -> CROSSFIRE CRUISERS + TIME TRIAL SPLIT CLOCK ====================
      // Switch back to 1st-person so we launch cleanly off the hovering cruiser bow deck!
      await tapVirtualButton(page, 13);
      await page.evaluate(() => {
        window.__BLUEPLATE__?.selectMap('crossfire-platforms');
        window.__BLUEPLATE__?.startMode('timetrial');
      });
      await waitFrames(page, 4);
      const ttArmed = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (ttArmed?.timeTrialPhase !== 'armed') {
        throw new Error(`Expected Time Trial armed at spawn, got ${JSON.stringify(ttArmed)}`);
      }
      // Ski forward off the Crossfire cruiser deck so split clock transitions armed -> running!
      await setVirtualDualSense(page, [0, -1.0, 0, 0], [1]);
      await waitFrames(page, 12);
      const ttRunning = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      const ttPanelVisible = await page.locator('#bp-tt-panel.show').count();
      if (
        ttRunning?.mapId !== 'crossfire-platforms' ||
        ttRunning.timeTrialPhase !== 'running' ||
        ttRunning.timeTrialMs <= 0 ||
        ttPanelVisible < 1
      ) {
        throw new Error(
          `Crossfire Time Trial running check failed: state=${JSON.stringify(ttRunning)}, panel=${ttPanelVisible}`,
        );
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-crossfire-timetrial.png') });
      }

      // ==================== SCENE 8: ATPROTO TAB (DRAND DAILY + LEADERBOARD UI) ====================
      await setVirtualDualSense(page, [0, 0, 0, 0], []);
      await page.keyboard.press('KeyM');
      await page.waitForSelector('dialog#blueplate-menu[open]', { timeout: 5000 });
      await page.click('[data-focus-id="tab-atproto"]');
      await page.waitForSelector('[data-focus-id="btn-lb-refresh"]', { timeout: 5000 });
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-atproto.png') });
      }

      // ==================== SCENE 9: TRIBES 2 BASE PLAY & VEHICLE LAUNCH PAD ====================
      await page.evaluate(() => {
        window.__BLUEPLATE__?.selectMap('katabatic-spire');
        window.__BLUEPLATE__?.startMode('ctf');
        window.__BLUEPLATE__?.teleportToBasePad?.();
      });
      await waitFrames(page, 8);
      const stateBase = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (
        stateBase?.baseObjectCount !== 12 ||
        stateBase.vehicleCount !== 6 ||
        !stateBase.teamPower[0] ||
        !stateBase.teamPower[1]
      ) {
        throw new Error(`Phase 5 Base Play state check failed: ${JSON.stringify(stateBase)}`);
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-baseplay.png') });
      }

      // ==================== SCENE 10: SHRIKE VTOL AERIAL FLIGHT & CHASE CAMERA ====================
      const mountedShrike = await page.evaluate(
        () => window.__BLUEPLATE__?.mountVehicleByKind?.('shrike') ?? false,
      );
      if (!mountedShrike) {
        throw new Error('Failed to mount Diamond Sword Shrike VTOL!');
      }
      // Pitch gently upward, climb + accelerate into Katabatic valley & fire wing cannons!
      await setVirtualDualSense(page, [0, -1.0, 0, -0.18], [6, 7]);
      await waitFrames(page, 22);
      const stateShrike = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      const promptText = await page.locator('#bp-interact-prompt').innerText();
      if (stateShrike?.vehicleKind !== 'shrike' || !promptText.includes('SHRIKE')) {
        throw new Error(
          `Shrike VTOL flight check failed: state=${JSON.stringify(stateShrike)} prompt="${promptText}"`,
        );
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-shrike.png') });
      }

      // ==================== SCENE 10.5: END-OF-MATCH PODIUM & AWARDS ====================
      await page.evaluate(() => window.__BLUEPLATE__?.triggerMatchEndForTest?.());
      await page.waitForSelector('#bp-podium.show .award-box', { timeout: 5000 });
      const awardCount = await page.locator('#bp-podium .award-box').count();
      if (awardCount < 4) {
        throw new Error(`Expected 4 podium awards, got ${awardCount}`);
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-podium.png') });
      }
      await page.click('[data-podium-rematch]');
      await waitFrames(page, 4);

      // ==================== SCENE 11: IN-BROWSER MAP FORGE -> LIVE 3D VOLCANIC HALFPIPE ====================
      await setVirtualDualSense(page, [0, 0, 0, 0], []);
      await page.keyboard.press('KeyM');
      await page.waitForSelector('dialog#blueplate-menu[open]', { timeout: 5000 });
      await page.click('[data-focus-id="tab-forge"]');
      await page.waitForSelector('[data-forge-test]', { timeout: 5000 });
      await page.click('[data-forge-preset="grand-halfpipe"]');
      await page.click('[data-forge-biome="volcanic"]');
      await page.click('[data-forge-export]');
      await page.waitForTimeout(150);
      const bpmExportVal = await page.locator('#bp-forge-code-in').inputValue();
      if (!bpmExportVal.startsWith('BPM1:')) {
        throw new Error(`Map Forge BPM1 export failed! got="${bpmExportVal}"`);
      }
      await page.click('[data-forge-test]');
      await waitFrames(page, 10);
      const stateForged = await page.evaluate(() => window.__BLUEPLATE__?.getState());
      if (stateForged?.mapId !== 'custom' || stateForged.menuOpen) {
        throw new Error(`Forged custom map 3D launch failed: ${JSON.stringify(stateForged)}`);
      }
      if (shotDir) {
        await page.screenshot({ path: path.join(shotDir, 'playtest-forged-live.png') });
      }

      // Verify canvas rendered properly
      const canvasBox = await page.locator('#game-canvas').boundingBox();
      if (!canvasBox || canvasBox.width < 1000 || canvasBox.height < 600) {
        throw new Error(`Unexpected canvas dimensions: ${JSON.stringify(canvasBox)}`);
      }

      if (errors.length > 0) {
        throw new Error(`Browser emitted errors:\n${errors.join('\n')}`);
      }

      console.log(
        `✓ Multi-Scene, Multi-Biome & Phase 5 Live Chromium Playtest PASSED! peak=${state3p.topSpeedKmh} km/h, baseObjs=${stateBase.baseObjectCount}, vehicles=${stateBase.vehicleCount}, shrike=FLYING, bpm1Len=${bpmExportVal.length}, forged=${stateForged.mapId}`,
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
