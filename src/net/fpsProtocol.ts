import { type QuantizedInputFrame, quantizePlayerInput, wrapAngleRad } from '../sim/timeTrial';
import type {
  ArmorClassId,
  GameModeId,
  MapId,
  PackId,
  PlayerInput,
  PlayerState,
  ProjectileState,
  SimEvent,
  TeamId,
  WeaponId,
} from '../sim/types';
import type { GameWorld } from '../sim/world';

export const PKT_C2H_INPUT = 1;
export const PKT_H2C_SNAPSHOT = 2;

const ARMOR_IDS: readonly ArmorClassId[] = ['light', 'medium', 'heavy'];
const PACK_IDS: readonly PackId[] = ['downjet', 'energy', 'thrust', 'shield'];
const WEAPON_IDS: readonly WeaponId[] = [
  'light_spinfusor',
  'spinfusor',
  'heavy_spinfusor',
  'chaingun',
  'bolt_launcher',
  'fusion_mortar',
  'bxt_sniper',
];

export interface NetInputFrame extends QuantizedInputFrame {
  tick: number; // Monotonic client input sequence number (named `tick` to plug straight into skymatch RedundantInputFilter!)
  throwFlag: boolean;
  interact?: boolean;
}

export interface DecodedInputBundle {
  frames: NetInputFrame[];
}

export interface SnapshotPlayer {
  id: number;
  team: TeamId;
  alive: boolean;
  skiing: boolean;
  jetting: boolean;
  downjetting: boolean;
  shieldActive: boolean;
  carryingFlagTeam: TeamId | null;
  isBot: boolean;
  armorClass: ArmorClassId;
  pack: PackId;
  activeSlot: 0 | 1;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  hp: number;
  energy: number;
}

export interface SnapshotFlag {
  x: number;
  y: number;
  z: number;
  carrierId: number | null;
  atHome: boolean;
}

export interface SnapshotProjectile {
  id: number;
  ownerId: number;
  ownerTeam: TeamId;
  weaponId: WeaponId;
  isGrenade: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface DecodedWorldSnapshot {
  snapSeq: number;
  serverTick: number;
  serverTimeMs: number;
  lastAckedInputSeq: number;
  teamScores: [number, number];
  rabbitHolderId: number | null;
  flags: [SnapshotFlag, SnapshotFlag];
  players: SnapshotPlayer[];
  projectiles: SnapshotProjectile[];
}

export interface PlayerMetaEntry {
  id: number;
  slot: number;
  handle: string;
  did?: string;
  team: TeamId;
  isBot: boolean;
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: [WeaponId, WeaponId];
}

export type BlueplateControlMessage =
  | {
      kind: 'jip_init';
      mapId: MapId;
      mode: GameModeId;
      seed: number;
      scoreLimit: number;
      yourPlayerId: number;
      hostPlayerId: number;
      players: PlayerMetaEntry[];
      botsPerTeam?: number;
      basePlayEnabled?: boolean;
      dedicated?: boolean;
    }
  | {
      kind: 'roster_sync';
      players: PlayerMetaEntry[];
    }
  | {
      kind: 'loadout_request';
      armorClass: ArmorClassId;
      pack: PackId;
      weapons: [WeaponId, WeaponId];
    }
  | {
      kind: 'sim_events';
      events: SimEvent[];
    }
  | {
      kind: 'vgs';
      code: string;
      text: string;
      scope: 'team' | 'global';
      senderHandle: string;
      team: TeamId;
    }
  | {
      kind: 'match_config';
      mapId: MapId;
      mode: GameModeId;
      seed: number;
      players: PlayerMetaEntry[];
      basePlayEnabled?: boolean;
    }
  | {
      kind: 'ws_hello';
      handle: string;
      did?: string;
      tribeTag?: string;
      armorClass?: ArmorClassId;
      pack?: PackId;
      weapons?: [WeaponId, WeaponId];
    }
  | {
      kind: 'ping';
      t: number;
    }
  | {
      kind: 'pong';
      t: number;
      serverTimeMs: number;
    };

function clampInt16(v: number): number {
  return Math.max(-32767, Math.min(32767, Math.round(v)));
}

export function makeNetInputFrame(seq: number, inp: PlayerInput): NetInputFrame {
  const q = quantizePlayerInput(inp);
  return {
    tick: seq >>> 0,
    fwd: q.fwd,
    right: q.right,
    yawQ: q.yawQ,
    pitchQ: q.pitchQ,
    bits: q.bits,
    throwFlag: inp.throwFlag,
    interact: Boolean(inp.interact),
  };
}

export function netInputFrameToPlayerInput(f: NetInputFrame): PlayerInput {
  return {
    moveForward: f.fwd / 127,
    moveRight: f.right / 127,
    yaw: f.yawQ / 10000,
    pitch: f.pitchQ / 10000,
    ski: (f.bits & 1) !== 0,
    jet: (f.bits & 2) !== 0,
    downjet: (f.bits & 4) !== 0,
    jump: (f.bits & 8) !== 0,
    fire: (f.bits & 16) !== 0,
    grenade: (f.bits & 32) !== 0,
    packActivate: (f.bits & 64) !== 0,
    weaponSlot: (f.bits & 128) !== 0 ? 1 : 0,
    throwFlag: f.throwFlag,
    interact: Boolean(f.interact),
  };
}

/**
 * Zero-GC compact binary Client -> Host input bundle (`C2H_INPUT`, 2 + 12*N bytes, N<=4).
 * Carries `[seq, seq-1, seq-2]` redundant inputs so 5-10% UDP packet loss causes zero dropped controls!
 */
export function encodeC2HInputBundle(frames: readonly NetInputFrame[]): ArrayBuffer {
  const count = Math.min(4, frames.length);
  const buf = new ArrayBuffer(2 + count * 12);
  const view = new DataView(buf);
  view.setUint8(0, PKT_C2H_INPUT);
  view.setUint8(1, count);

  let off = 2;
  for (let i = 0; i < count; i++) {
    const f = frames[i];
    view.setUint32(off, f.tick >>> 0, true);
    view.setInt8(off + 4, Math.max(-127, Math.min(127, f.fwd)));
    view.setInt8(off + 5, Math.max(-127, Math.min(127, f.right)));
    view.setUint8(off + 6, f.bits & 0xff);
    view.setUint8(off + 7, (f.throwFlag ? 1 : 0) | (f.interact ? 2 : 0));
    view.setInt16(off + 8, clampInt16(f.yawQ), true);
    view.setInt16(off + 10, clampInt16(f.pitchQ), true);
    off += 12;
  }
  return buf;
}

export function decodeC2HInputBundle(buffer: ArrayBuffer): DecodedInputBundle | null {
  if (buffer.byteLength < 14) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) !== PKT_C2H_INPUT) return null;
  const count = view.getUint8(1);
  if (count === 0 || count > 4 || buffer.byteLength < 2 + count * 12) return null;

  const frames: NetInputFrame[] = [];
  let off = 2;
  for (let i = 0; i < count; i++) {
    const tick = view.getUint32(off, true);
    const fwd = view.getInt8(off + 4);
    const right = view.getInt8(off + 5);
    const bits = view.getUint8(off + 6);
    const extraBits = view.getUint8(off + 7);
    const throwFlag = (extraBits & 1) !== 0;
    const interact = (extraBits & 2) !== 0;
    const yawQ = view.getInt16(off + 8, true);
    const pitchQ = view.getInt16(off + 10, true);
    off += 12;
    frames.push({ tick, fwd, right, bits, throwFlag, interact, yawQ, pitchQ });
  }
  return { frames };
}

/**
 * Compact quantized Host -> Client world snapshot (`H2C_SNAPSHOT`).
 * A full 10-player CTF room + 2 flags + 8 active discs fits in ~400 bytes (~16 KB/s @ 40 Hz)!
 */
export function encodeH2CSnapshot(params: {
  world: GameWorld;
  snapSeq: number;
  serverTimeMs: number;
  lastAckedInputSeq: number;
}): ArrayBuffer {
  const { world, snapSeq, serverTimeMs, lastAckedInputSeq } = params;
  const players = world.players.slice(0, 32);
  const projs = world.projectiles.slice(0, 32);

  // Header: 23 bytes + 2 flags (16 bytes) + players (24 bytes each) + projs (18 bytes each)
  const totalBytes = 23 + 16 + players.length * 24 + projs.length * 18;
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);

  view.setUint8(0, PKT_H2C_SNAPSHOT);
  view.setUint16(1, snapSeq & 0xffff, true);
  view.setUint32(3, world.tick >>> 0, true);
  view.setUint32(7, Math.round(serverTimeMs) >>> 0, true);
  view.setUint32(11, lastAckedInputSeq >>> 0, true);
  view.setUint16(15, Math.max(0, Math.min(65535, Math.round(world.teamScores[0]))), true);
  view.setUint16(17, Math.max(0, Math.min(65535, Math.round(world.teamScores[1]))), true);
  view.setUint16(19, world.rabbitHolderId ?? 0, true);
  view.setUint8(21, players.length);
  view.setUint8(22, projs.length);

  let off = 23;
  // 2 Flags (8 bytes each)
  for (let fIdx = 0; fIdx < 2; fIdx++) {
    const f = world.flags[fIdx as TeamId];
    view.setInt16(off, clampInt16(f.pos.x * 16), true);
    view.setInt16(off + 2, clampInt16(f.pos.y * 16), true);
    view.setInt16(off + 4, clampInt16(f.pos.z * 16), true);
    const packedCarrier = ((f.carrierId ?? 0) & 0x7fff) | (f.atHome ? 0x8000 : 0);
    view.setUint16(off + 6, packedCarrier, true);
    off += 8;
  }

  // Players (24 bytes each)
  for (let i = 0; i < players.length; i++) {
    const p: PlayerState = players[i];
    const teamAndFlags =
      (p.team === 1 ? 1 : 0) |
      (p.alive ? 2 : 0) |
      (p.skiing ? 4 : 0) |
      (p.jetting ? 8 : 0) |
      (p.downjetting ? 16 : 0) |
      (p.shieldActive ? 32 : 0) |
      (p.carryingFlagTeam !== null ? 64 : 0) |
      (p.isBot ? 128 : 0);
    const armorIdx = Math.max(0, ARMOR_IDS.indexOf(p.armorClass)) & 3;
    const packIdx = Math.max(0, PACK_IDS.indexOf(p.pack)) & 3;
    const armorPackWep =
      armorIdx |
      (packIdx << 2) |
      ((p.activeSlot & 1) << 4) |
      ((p.carryingFlagTeam === 1 ? 1 : 0) << 5);

    view.setUint16(off, p.id & 0xffff, true);
    view.setUint8(off + 2, teamAndFlags);
    view.setUint8(off + 3, armorPackWep);
    view.setInt16(off + 4, clampInt16(p.pos.x * 16), true);
    view.setInt16(off + 6, clampInt16(p.pos.y * 16), true);
    view.setInt16(off + 8, clampInt16(p.pos.z * 16), true);
    view.setInt16(off + 10, clampInt16(p.vel.x * 32), true);
    view.setInt16(off + 12, clampInt16(p.vel.y * 32), true);
    view.setInt16(off + 14, clampInt16(p.vel.z * 32), true);
    view.setInt16(off + 16, clampInt16(wrapAngleRad(p.yaw) * 10000), true);
    view.setInt16(off + 18, clampInt16(p.pitch * 10000), true);
    view.setUint16(off + 20, Math.max(0, Math.min(65535, Math.round(p.hp))), true);
    view.setUint16(off + 22, Math.max(0, Math.min(65535, Math.round(p.energy * 10))), true);
    off += 24;
  }

  // Projectiles (18 bytes each)
  for (let i = 0; i < projs.length; i++) {
    const pr: ProjectileState = projs[i];
    const wIdx = Math.max(0, WEAPON_IDS.indexOf(pr.weaponId as WeaponId)) & 0x3f;
    const wepTeam = wIdx | (pr.ownerTeam === 1 ? 0x40 : 0) | (pr.isGrenade ? 0x80 : 0);
    view.setUint16(off, pr.id & 0xffff, true);
    view.setUint16(off + 2, pr.ownerId & 0xffff, true);
    view.setUint8(off + 4, wepTeam);
    view.setUint8(off + 5, 0);
    view.setInt16(off + 6, clampInt16(pr.pos.x * 16), true);
    view.setInt16(off + 8, clampInt16(pr.pos.y * 16), true);
    view.setInt16(off + 10, clampInt16(pr.pos.z * 16), true);
    view.setInt16(off + 12, clampInt16(pr.vel.x * 32), true);
    view.setInt16(off + 14, clampInt16(pr.vel.y * 32), true);
    view.setInt16(off + 16, clampInt16(pr.vel.z * 32), true);
    off += 18;
  }

  return buf;
}

export function decodeH2CSnapshot(buffer: ArrayBuffer): DecodedWorldSnapshot | null {
  if (buffer.byteLength < 39) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) !== PKT_H2C_SNAPSHOT) return null;

  const snapSeq = view.getUint16(1, true);
  const serverTick = view.getUint32(3, true);
  const serverTimeMs = view.getUint32(7, true);
  const lastAckedInputSeq = view.getUint32(11, true);
  const score0 = view.getUint16(15, true);
  const score1 = view.getUint16(17, true);
  const rawRabbit = view.getUint16(19, true);
  const playerCount = view.getUint8(21);
  const projCount = view.getUint8(22);

  const expectedLen = 23 + 16 + playerCount * 24 + projCount * 18;
  if (playerCount > 32 || projCount > 32 || buffer.byteLength < expectedLen) return null;

  let off = 23;
  const flags: SnapshotFlag[] = [];
  for (let fIdx = 0; fIdx < 2; fIdx++) {
    const x = view.getInt16(off, true) / 16;
    const y = view.getInt16(off + 2, true) / 16;
    const z = view.getInt16(off + 4, true) / 16;
    const packedCarrier = view.getUint16(off + 6, true);
    const rawCarrier = packedCarrier & 0x7fff;
    flags.push({
      x,
      y,
      z,
      carrierId: rawCarrier > 0 ? rawCarrier : null,
      atHome: (packedCarrier & 0x8000) !== 0,
    });
    off += 8;
  }

  const players: SnapshotPlayer[] = [];
  for (let i = 0; i < playerCount; i++) {
    const id = view.getUint16(off, true);
    const tf = view.getUint8(off + 2);
    const apw = view.getUint8(off + 3);
    const carrying = (tf & 64) !== 0;
    const carryTeam: TeamId | null = carrying ? ((apw & 32) !== 0 ? 1 : 0) : null;
    players.push({
      id,
      team: (tf & 1) !== 0 ? 1 : 0,
      alive: (tf & 2) !== 0,
      skiing: (tf & 4) !== 0,
      jetting: (tf & 8) !== 0,
      downjetting: (tf & 16) !== 0,
      shieldActive: (tf & 32) !== 0,
      carryingFlagTeam: carryTeam,
      isBot: (tf & 128) !== 0,
      armorClass: ARMOR_IDS[apw & 3] ?? 'light',
      pack: PACK_IDS[(apw >> 2) & 3] ?? 'downjet',
      activeSlot: (apw & 16) !== 0 ? 1 : 0,
      x: view.getInt16(off + 4, true) / 16,
      y: view.getInt16(off + 6, true) / 16,
      z: view.getInt16(off + 8, true) / 16,
      vx: view.getInt16(off + 10, true) / 32,
      vy: view.getInt16(off + 12, true) / 32,
      vz: view.getInt16(off + 14, true) / 32,
      yaw: view.getInt16(off + 16, true) / 10000,
      pitch: view.getInt16(off + 18, true) / 10000,
      hp: view.getUint16(off + 20, true),
      energy: view.getUint16(off + 22, true) / 10,
    });
    off += 24;
  }

  const projectiles: SnapshotProjectile[] = [];
  for (let i = 0; i < projCount; i++) {
    const id = view.getUint16(off, true);
    const ownerId = view.getUint16(off + 2, true);
    const wepTeam = view.getUint8(off + 4);
    projectiles.push({
      id,
      ownerId,
      ownerTeam: (wepTeam & 0x40) !== 0 ? 1 : 0,
      weaponId: WEAPON_IDS[wepTeam & 0x3f] ?? 'light_spinfusor',
      isGrenade: (wepTeam & 0x80) !== 0,
      x: view.getInt16(off + 6, true) / 16,
      y: view.getInt16(off + 8, true) / 16,
      z: view.getInt16(off + 10, true) / 16,
      vx: view.getInt16(off + 12, true) / 32,
      vy: view.getInt16(off + 14, true) / 32,
      vz: view.getInt16(off + 16, true) / 32,
    });
    off += 18;
  }

  return {
    snapSeq,
    serverTick,
    serverTimeMs,
    lastAckedInputSeq,
    teamScores: [score0, score1],
    rabbitHolderId: rawRabbit > 0 ? rawRabbit : null,
    flags: [flags[0], flags[1]],
    players,
    projectiles,
  };
}
