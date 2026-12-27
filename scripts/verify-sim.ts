import { len3, MS_TO_KMH, SIM_DT } from '../src/sim/detMath';
import { KATABATIC_SPIRE } from '../src/sim/terrain';
import { type ArmorClassId, neutralInput } from '../src/sim/types';
import { GameWorld } from '../src/sim/world';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`VERIFY:SIM FAILED — ${msg}`);
}

console.log('=== BLUEPLATE Headless 120 Hz Simulation Verification ===');

// 1. Verify all 3 Armor Classes (Light, Medium, Heavy) can ski, jet, and Downjet without NaN
for (const cls of ['light', 'medium', 'heavy'] as ArmorClassId[]) {
  const w = new GameWorld({ mode: 'sandbox', humanClass: cls, humanPack: 'downjet' });
  const h = w.getHuman();
  h.pos = { x: -110, y: KATABATIC_SPIRE.heightAt(-110, 240) + 12, z: 240 };
  h.vel = { x: -15, y: 0, z: -22 };

  let peakKmh = 0;
  for (let i = 0; i < 600; i++) {
    const inp = neutralInput(0.35, -0.1);
    inp.ski = true;
    inp.downjet = i < 160;
    inp.jet = i >= 260 && i < 360;
    inp.moveForward = 1;
    w.step(inp, SIM_DT);
    const spd = len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH;
    if (spd > peakKmh) peakKmh = spd;
    assert(
      Number.isFinite(h.pos.x) && Number.isFinite(h.pos.y) && Number.isFinite(h.pos.z),
      `${cls} produced non-finite position at tick ${i}`,
    );
  }
  console.log(`  ✓ ${cls.toUpperCase()} bowl run peak speed: ${peakKmh.toFixed(1)} km/h`);
  assert(peakKmh > 145, `${cls} failed to build ski momentum (${peakKmh.toFixed(1)} km/h)`);
}

// 2. Full 30-second (3600 tick) 5v5 CTF bot stress test
const ctf = new GameWorld({ mode: 'ctf', botsPerTeam: 5, botDifficulty: 'shazbot', seed: 7777 });
let totalProjectilesFired = 0;
let totalKills = 0;
let totalFlagEvents = 0;

for (let i = 0; i < 3600; i++) {
  const inp = neutralInput(0, -0.05);
  inp.ski = true;
  inp.moveForward = 1;
  const evs = ctf.step(inp, SIM_DT);
  for (const e of evs) {
    if (e.type === 'weapon_fire') totalProjectilesFired++;
    if (e.type === 'kill') totalKills++;
    if (e.type === 'flag_grab' || e.type === 'flag_cap' || e.type === 'flag_return')
      totalFlagEvents++;
  }
}

for (const p of ctf.players) {
  assert(
    Number.isFinite(p.pos.x) &&
      Number.isFinite(p.pos.y) &&
      Number.isFinite(p.pos.z) &&
      Math.abs(p.pos.x) <= KATABATIC_SPIRE.halfExtent &&
      Math.abs(p.pos.z) <= KATABATIC_SPIRE.halfExtent,
    `Player ${p.handle} escaped bounds or went NaN`,
  );
}

const fastestBot = Math.max(...ctf.players.filter((p) => p.isBot).map((p) => p.topSpeedKmh));
console.log(
  `  ✓ 5v5 CTF 30s bot stress: ${totalProjectilesFired} shots, ${totalKills} kills, ${totalFlagEvents} flag events, fastest bot ${fastestBot.toFixed(1)} km/h`,
);
assert(totalProjectilesFired > 40, 'Bots did not engage in combat');
assert(fastestBot > 110, `Bots did not ski fast enough (${fastestBot.toFixed(1)} km/h)`);

console.log('=== ALL HEADLESS SIM INVARIANTS PASSED ===');
