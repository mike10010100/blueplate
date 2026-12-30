import { AdaptiveJitterBuffer, isNewerSeq16 } from '@mike10010100/skymatch';
import { ARMOR_CLASSES, WEAPONS } from '../content/loadouts';
import { clamp, SIM_DT, type Vec3 } from '../sim/detMath';
import { stepPlayerMovement } from '../sim/movement';
import { wrapAngleRad } from '../sim/timeTrial';
import type { MapDefinition, PlayerInput, PlayerState, ProjectileState } from '../sim/types';
import type { GameWorld } from '../sim/world';
import type { DecodedWorldSnapshot, SnapshotPlayer } from './fpsProtocol';

interface PendingPredictedInput {
  seq: number;
  input: PlayerInput;
  predPos: Vec3;
  predVel: Vec3;
}

const MAX_PENDING_INPUTS = 160;
const RECONCILE_POS_THRESHOLD_M = 0.08;
const SNAP_TELEPORT_THRESHOLD_M = 14.0;

/**
 * Phase 4 Client-Side Prediction & Authoritative Reconciliation:
 * - Guest simulates local skiing/jet/downjet at 120 Hz with 0 ms input feel
 * - Buffers unacknowledged inputs up to 160 ticks (~1.3s)
 * - When authoritative `H2C_SNAPSHOT` arrives with `lastAckedInputSeq`, compares predicted pose
 *   and smoothly replays unacked ticks while exponentially decaying any tiny visual offset!
 */
export class ClientPredictionController {
  private pending: PendingPredictedInput[] = [];
  smoothOffset: Vec3 = { x: 0, y: 0, z: 0 };
  reconcileCount = 0;
  lastErrorMeters = 0;

  recordPredictedStep(seq: number, input: PlayerInput, player: PlayerState): void {
    this.pending.push({
      seq,
      input: { ...input },
      predPos: { ...player.pos },
      predVel: { ...player.vel },
    });
    if (this.pending.length > MAX_PENDING_INPUTS) {
      this.pending.shift();
    }
  }

  reconcile(
    auth: SnapshotPlayer,
    lastAckedSeq: number,
    localPlayer: PlayerState,
    map: MapDefinition,
    timeSec: number,
  ): boolean {
    const prevPos = { ...localPlayer.pos };
    const wasAlive = localPlayer.alive;

    // Always sync non-predicted authoritative combat & inventory vitals
    localPlayer.hp = auth.hp;
    localPlayer.alive = auth.alive;
    localPlayer.carryingFlagTeam = auth.carryingFlagTeam;
    localPlayer.team = auth.team;
    localPlayer.armorClass = auth.armorClass;
    localPlayer.pack = auth.pack;
    localPlayer.maxHp = ARMOR_CLASSES[auth.armorClass].maxHp;

    // Locate the predicted entry matching `lastAckedSeq` (if still in buffer)
    let matchedIdx = -1;
    for (let i = 0; i < this.pending.length; i++) {
      if (this.pending[i].seq === lastAckedSeq) {
        matchedIdx = i;
        break;
      }
    }

    // Drop all acknowledged inputs <= lastAckedSeq
    const remaining: PendingPredictedInput[] = [];
    for (let i = 0; i < this.pending.length; i++) {
      if (this.pending[i].seq > lastAckedSeq) {
        remaining.push(this.pending[i]);
      }
    }

    // Check position divergence at the acknowledged tick
    let errDist = 0;
    if (matchedIdx >= 0) {
      const m = this.pending[matchedIdx];
      errDist = Math.hypot(auth.x - m.predPos.x, auth.y - m.predPos.y, auth.z - m.predPos.z);
    } else {
      errDist = Math.hypot(auth.x - prevPos.x, auth.y - prevPos.y, auth.z - prevPos.z);
    }
    this.lastErrorMeters = errDist;
    this.pending = remaining;

    const respawnedOrDied = wasAlive !== auth.alive;
    if (!auth.alive) {
      localPlayer.pos = { x: auth.x, y: auth.y, z: auth.z };
      localPlayer.vel = { x: auth.vx, y: auth.vy, z: auth.vz };
      localPlayer.energy = auth.energy;
      this.pending = [];
      this.smoothOffset = { x: 0, y: 0, z: 0 };
      return true;
    }

    if (!respawnedOrDied && errDist < RECONCILE_POS_THRESHOLD_M) {
      return false;
    }

    // Authoritative correction: rewind to Host state at `lastAckedSeq`, then replay unacked ticks!
    localPlayer.pos = { x: auth.x, y: auth.y, z: auth.z };
    localPlayer.vel = { x: auth.vx, y: auth.vy, z: auth.vz };
    localPlayer.energy = auth.energy;
    localPlayer.skiing = auth.skiing;
    localPlayer.jetting = auth.jetting;
    localPlayer.downjetting = auth.downjetting;
    localPlayer.shieldActive = auth.shieldActive;

    for (let i = 0; i < this.pending.length; i++) {
      const entry = this.pending[i];
      stepPlayerMovement(localPlayer, entry.input, map, SIM_DT, timeSec);
      entry.predPos = { ...localPlayer.pos };
      entry.predVel = { ...localPlayer.vel };
    }

    const dx = prevPos.x - localPlayer.pos.x;
    const dy = prevPos.y - localPlayer.pos.y;
    const dz = prevPos.z - localPlayer.pos.z;
    const visualJump = Math.hypot(dx, dy, dz);
    if (respawnedOrDied || visualJump > SNAP_TELEPORT_THRESHOLD_M) {
      this.smoothOffset = { x: 0, y: 0, z: 0 };
    } else {
      this.smoothOffset.x += dx;
      this.smoothOffset.y += dy;
      this.smoothOffset.z += dz;
    }
    this.reconcileCount++;
    return true;
  }

  decayVisualOffset(dt: number): void {
    const k = Math.exp(-24 * dt);
    this.smoothOffset.x *= k;
    this.smoothOffset.y *= k;
    this.smoothOffset.z *= k;
    if (Math.abs(this.smoothOffset.x) < 0.002) this.smoothOffset.x = 0;
    if (Math.abs(this.smoothOffset.y) < 0.002) this.smoothOffset.y = 0;
    if (Math.abs(this.smoothOffset.z) < 0.002) this.smoothOffset.z = 0;
  }

  getPendingCount(): number {
    return this.pending.length;
  }

  reset(): void {
    this.pending = [];
    this.smoothOffset = { x: 0, y: 0, z: 0 };
    this.reconcileCount = 0;
    this.lastErrorMeters = 0;
  }
}

interface BufferedSnapshot {
  localRecvMs: number;
  snap: DecodedWorldSnapshot;
}

/**
 * Adaptive Jitter-Buffered Remote Entity Interpolator:
 * Smoothly renders remote players, flags, and projectiles across `35..120 ms` adaptive delay
 * computed by `skymatch`'s `AdaptiveJitterBuffer`.
 */
export class RemoteEntityInterpolator {
  readonly jitter = new AdaptiveJitterBuffer({
    snapshotIntervalMs: 25, // 40 Hz Host snapshots
    minInterpMs: 35,
    maxInterpMs: 120,
  });

  private buffer: BufferedSnapshot[] = [];
  private highestSeq: number | null = null;

  pushSnapshot(snap: DecodedWorldSnapshot, localNowMs: number): boolean {
    if (this.highestSeq !== null && !isNewerSeq16(snap.snapSeq, this.highestSeq)) {
      return false;
    }
    this.highestSeq = snap.snapSeq;
    this.jitter.recordPacket(snap.snapSeq, snap.serverTimeMs, localNowMs);
    this.buffer.push({ localRecvMs: localNowMs, snap });
    if (this.buffer.length > 16) {
      this.buffer.shift();
    }
    return true;
  }

  getLatestSnapshot(): DecodedWorldSnapshot | null {
    return this.buffer.length > 0 ? this.buffer[this.buffer.length - 1].snap : null;
  }

  applyToWorld(world: GameWorld, localPlayerId: number, localNowMs: number): void {
    if (this.buffer.length === 0) return;

    const interpDelayMs = this.jitter.getRecommendedInterpDelayMs();
    const renderTimeMs = localNowMs - interpDelayMs;

    let a = this.buffer[0];
    let b = this.buffer[this.buffer.length - 1];
    let alpha = 1;

    if (this.buffer.length >= 2) {
      if (renderTimeMs <= this.buffer[0].localRecvMs) {
        a = this.buffer[0];
        b = this.buffer[1];
        alpha = 0;
      } else if (renderTimeMs >= b.localRecvMs) {
        a = this.buffer[this.buffer.length - 2];
        b = this.buffer[this.buffer.length - 1];
        alpha = 1;
      } else {
        for (let i = 0; i < this.buffer.length - 1; i++) {
          const cur = this.buffer[i];
          const nxt = this.buffer[i + 1];
          if (cur.localRecvMs <= renderTimeMs && renderTimeMs <= nxt.localRecvMs) {
            a = cur;
            b = nxt;
            const span = Math.max(1, nxt.localRecvMs - cur.localRecvMs);
            alpha = clamp((renderTimeMs - cur.localRecvMs) / span, 0, 1);
            break;
          }
        }
      }
    }

    const latest = this.buffer[this.buffer.length - 1].snap;
    world.teamScores = [...latest.teamScores] as [number, number];
    world.rabbitHolderId = latest.rabbitHolderId;

    // 1. Interpolate remote players (never overwrite local predicted player pos/vel!)
    const prevById = new Map<number, SnapshotPlayer>();
    for (const sp of a.snap.players) prevById.set(sp.id, sp);

    for (const spB of b.snap.players) {
      if (spB.id === localPlayerId) continue;
      let target = world.players.find((pl) => pl.id === spB.id);
      if (!target) {
        const spec = ARMOR_CLASSES[spB.armorClass];
        target = {
          id: spB.id,
          handle: spB.isBot ? `[BOT] #${spB.id}` : `PEER #${spB.id}`,
          team: spB.team,
          isHuman: !spB.isBot,
          isBot: spB.isBot,
          botRole: 'duelist',
          armorClass: spB.armorClass,
          pack: spB.pack,
          weapons: [...spec.defaultWeapons],
          activeSlot: spB.activeSlot,
          grenadeType: spec.defaultGrenade,
          grenadeAmmo: 3,
          pos: { x: spB.x, y: spB.y, z: spB.z },
          vel: { x: spB.vx, y: spB.vy, z: spB.vz },
          yaw: spB.yaw,
          pitch: spB.pitch,
          hp: spB.hp,
          maxHp: spec.maxHp,
          energy: spB.energy,
          maxEnergy: spec.maxEnergy,
          energyRegenTimer: 0,
          hpRegenTimer: 0,
          grounded: false,
          skiing: spB.skiing,
          jetting: spB.jetting,
          downjetting: spB.downjetting,
          shieldActive: spB.shieldActive,
          thrustCooldown: 0,
          fireCooldown: 0,
          grenadeCooldown: 0,
          ammoInMag: [999, 999],
          reloadTimer: 0,
          alive: spB.alive,
          respawnTimer: 0,
          carryingFlagTeam: spB.carryingFlagTeam,
          kills: 0,
          deaths: 0,
          killStreak: 0,
          bluePlates: 0,
          flagCaps: 0,
          flagReturns: 0,
          fastestGrabKmh: 0,
          score: 0,
          topSpeedKmh: 0,
          lastTerrainNormal: { x: 0, y: 1, z: 0 },
          lastDamagedBy: null,
          lastDamagedAtSec: -999,
          lastKilledBy: null,
          lastKilledWeapon: null,
          lastKilledAtSec: -999,
          botRouteIdx: 0,
          botWaypointIdx: 0,
          botTargetId: null,
          botStrafeDir: 1,
          botDecisionTimer: 0,
          botBoostTimer: 0,
        };
        world.players.push(target);
      }

      const spA = prevById.get(spB.id);
      const bigJump =
        spA && Math.hypot(spB.x - spA.x, spB.y - spA.y, spB.z - spA.z) > SNAP_TELEPORT_THRESHOLD_M;
      if (spA?.alive && spB.alive && !bigJump) {
        target.pos.x = spA.x + (spB.x - spA.x) * alpha;
        target.pos.y = spA.y + (spB.y - spA.y) * alpha;
        target.pos.z = spA.z + (spB.z - spA.z) * alpha;
        target.vel.x = spA.vx + (spB.vx - spA.vx) * alpha;
        target.vel.y = spA.vy + (spB.vy - spA.vy) * alpha;
        target.vel.z = spA.vz + (spB.vz - spA.vz) * alpha;
        target.yaw = spA.yaw + wrapAngleRad(spB.yaw - spA.yaw) * alpha;
        target.pitch = spA.pitch + (spB.pitch - spA.pitch) * alpha;
      } else {
        target.pos.x = spB.x;
        target.pos.y = spB.y;
        target.pos.z = spB.z;
        target.vel.x = spB.vx;
        target.vel.y = spB.vy;
        target.vel.z = spB.vz;
        target.yaw = spB.yaw;
        target.pitch = spB.pitch;
      }

      target.team = spB.team;
      target.alive = spB.alive;
      target.skiing = spB.skiing;
      target.jetting = spB.jetting;
      target.downjetting = spB.downjetting;
      target.shieldActive = spB.shieldActive;
      target.carryingFlagTeam = spB.carryingFlagTeam;
      target.isBot = spB.isBot;
      target.isHuman = !spB.isBot;
      target.armorClass = spB.armorClass;
      target.pack = spB.pack;
      target.activeSlot = spB.activeSlot;
      target.hp = spB.hp;
      target.maxHp = ARMOR_CLASSES[spB.armorClass].maxHp;
      target.energy = spB.energy;
    }

    // 2. Interpolate CTF / Rabbit Flags
    for (let t = 0; t < 2; t++) {
      const fA = a.snap.flags[t as 0 | 1];
      const fB = b.snap.flags[t as 0 | 1];
      const wf = world.flags[t as 0 | 1];
      const flagJump = Math.hypot(fB.x - fA.x, fB.y - fA.y, fB.z - fA.z) > 20;
      if (!flagJump) {
        wf.pos.x = fA.x + (fB.x - fA.x) * alpha;
        wf.pos.y = fA.y + (fB.y - fA.y) * alpha;
        wf.pos.z = fA.z + (fB.z - fA.z) * alpha;
      } else {
        wf.pos.x = fB.x;
        wf.pos.y = fB.y;
        wf.pos.z = fB.z;
      }
      wf.carrierId = latest.flags[t as 0 | 1].carrierId;
      wf.atHome = latest.flags[t as 0 | 1].atHome;
    }

    // 3. Smoothly render latest authoritative projectiles (extrapolated forward cleanly by elapsed ms since recv)
    const latestEntry = this.buffer[this.buffer.length - 1];
    const extrapSec = clamp((localNowMs - latestEntry.localRecvMs) / 1000, 0, 0.06);
    const nextProjs: ProjectileState[] = [];
    for (let i = 0; i < latest.projectiles.length; i++) {
      const pr = latest.projectiles[i];
      const wepSpec = WEAPONS[pr.weaponId] ?? WEAPONS.light_spinfusor;
      nextProjs.push({
        id: pr.id,
        ownerId: pr.ownerId,
        ownerTeam: pr.ownerTeam,
        weaponId: pr.weaponId,
        isGrenade: pr.isGrenade,
        pos: {
          x: pr.x + pr.vx * extrapSec,
          y: pr.y + pr.vy * extrapSec,
          z: pr.z + pr.vz * extrapSec,
        },
        prevPos: { x: pr.x, y: pr.y, z: pr.z },
        vel: { x: pr.vx, y: pr.vy, z: pr.vz },
        age: 0,
        maxLifetime: wepSpec.maxLifetimeSec,
        gravityScale: wepSpec.gravityScale,
        splashRadius: wepSpec.splashRadius,
        directDamage: wepSpec.directDamage,
        splashDamage: wepSpec.splashDamage,
        impulse: wepSpec.impulse,
        selfImpulseScale: wepSpec.selfImpulseScale,
        selfDamageScale: wepSpec.selfDamageScale,
        armTime: wepSpec.armTimeSec,
        bounces: wepSpec.bounces,
        knocksFlag: false,
        colorHex: wepSpec.colorHex,
        discShape: wepSpec.discShape,
        midairAccolade: wepSpec.midairAccolade,
      });
    }
    world.projectiles = nextProjs;
  }

  reset(): void {
    this.buffer = [];
    this.highestSeq = null;
    this.jitter.reset();
  }
}
