import type { Vec3 } from './detMath';

export type TeamId = 0 | 1; // 0 = Diamond Sword (Cyan), 1 = Blood Eagle (Crimson)
export type ArmorClassId = 'light' | 'medium' | 'heavy';
export type PackId = 'downjet' | 'energy' | 'thrust' | 'shield';
export type WeaponId =
  | 'light_spinfusor'
  | 'spinfusor'
  | 'heavy_spinfusor'
  | 'chaingun'
  | 'bolt_launcher'
  | 'fusion_mortar'
  | 'bxt_sniper';
export type GrenadeId = 'impact_nitron' | 'frag_grenade';
export type GameModeId = 'sandbox' | 'ctf' | 'tdm' | 'rabbit' | 'arena' | 'timetrial';
export type MapId =
  | 'katabatic-spire'
  | 'sunburst-canyon'
  | 'crossfire-platforms'
  | 'raindance-basin'
  | 'crucible-bowl'
  | 'custom';
export type BiomeKind = 'alpine' | 'canyon' | 'ocean' | 'highlands' | 'volcanic';
export type BaseObjectKind = 'generator' | 'turret' | 'sensor' | 'inventory' | 'vpad';
export type VehicleKind = 'grav_cycle' | 'shrike' | 'beowulf';
export type BotDifficulty = 'rookie' | 'veteran' | 'shazbot';
export type BotRole = 'capper' | 'chaser' | 'duelist' | 'hof' | 'raider' | 'tech';

export interface PlayerInput {
  moveForward: number; // -1..1
  moveRight: number; // -1..1
  yaw: number; // radians, 0 = -Z
  pitch: number; // radians, clamped [-1.48, 1.48]
  ski: boolean;
  jet: boolean;
  downjet: boolean;
  jump: boolean;
  fire: boolean;
  grenade: boolean;
  packActivate: boolean;
  weaponSlot: 0 | 1;
  throwFlag: boolean;
  interact?: boolean;
}

export function neutralInput(yaw = 0, pitch = 0): PlayerInput {
  return {
    moveForward: 0,
    moveRight: 0,
    yaw,
    pitch,
    ski: false,
    jet: false,
    downjet: false,
    jump: false,
    fire: false,
    grenade: false,
    packActivate: false,
    weaponSlot: 0,
    throwFlag: false,
    interact: false,
  };
}

export interface ArmorSpec {
  id: ArmorClassId;
  name: string;
  callsign: string;
  maxHp: number;
  maxEnergy: number;
  energyRegen: number;
  energyRegenDelay: number;
  runSpeed: number;
  groundAccel: number;
  skiCarveAccel: number;
  skiMaxSoftSpeed: number; // m/s before soft aero drag ramps
  jetAccelUp: number;
  jetAccelHoriz: number;
  jetEnergyPerSec: number;
  downjetAccelDown: number;
  downjetSlopeBoost: number;
  downjetEnergyPerSec: number;
  airControlAccel: number;
  jumpImpulse: number;
  mass: number;
  radius: number;
  eyeHeight: number;
  height: number;
  defaultWeapons: [WeaponId, WeaponId];
  defaultGrenade: GrenadeId;
  defaultPack: PackId;
  allowedWeapons: WeaponId[];
  allowedPacks: PackId[];
}

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  shortName: string;
  projectileSpeed: number; // m/s
  inheritance: number; // 0..1 player velocity inherited
  gravityScale: number; // 0 for spinfusor, 1 for mortar/bolt
  fireIntervalSec: number;
  directDamage: number;
  splashDamage: number;
  splashRadius: number;
  impulse: number; // radial knockback m/s at epicenter
  selfImpulseScale: number;
  selfDamageScale: number;
  maxLifetimeSec: number;
  armTimeSec: number; // e.g. mortar bounce/arming
  bounces: boolean;
  energyCost: number;
  colorHex: number;
  discShape: boolean;
  midairAccolade: 'BLUE PLATE SPECIAL' | 'AIR MAIL' | 'MORTAR MIDAIR' | null;
  magSize?: number;
  reloadSec?: number;
}

export interface GrenadeSpec {
  id: GrenadeId;
  name: string;
  throwSpeed: number;
  inheritance: number;
  gravityScale: number;
  fuseSec: number; // 0 = detonate on impact
  damage: number;
  splashRadius: number;
  impulse: number;
  selfImpulseScale: number;
  selfDamageScale: number;
  knocksFlag: boolean;
  cooldownSec: number;
  maxAmmo: number;
  colorHex: number;
}

export interface PlayerState {
  id: number;
  handle: string;
  team: TeamId;
  isHuman: boolean;
  isBot: boolean;
  botRole: BotRole;
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: [WeaponId, WeaponId];
  activeSlot: 0 | 1;
  grenadeType: GrenadeId;
  grenadeAmmo: number;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  energyRegenTimer: number;
  hpRegenTimer: number;
  grounded: boolean;
  skiing: boolean;
  jetting: boolean;
  downjetting: boolean;
  shieldActive: boolean;
  thrustCooldown: number;
  fireCooldown: number;
  grenadeCooldown: number;
  ammoInMag: [number, number];
  reloadTimer: number;
  alive: boolean;
  respawnTimer: number;
  carryingFlagTeam: TeamId | null;
  vehicleId?: number | null;
  lastResupplySec?: number;
  kills: number;
  deaths: number;
  killStreak: number;
  bluePlates: number;
  flagCaps: number;
  flagReturns: number;
  fastestGrabKmh: number;
  score: number;
  topSpeedKmh: number;
  lastTerrainNormal: Vec3;
  lastDamagedBy: number | null;
  lastDamagedAtSec: number;
  lastKilledBy: number | null;
  lastKilledWeapon: string | null;
  lastKilledAtSec: number;
  botRouteIdx: number;
  botWaypointIdx: number;
  botTargetId: number | null;
  botStrafeDir: number;
  botDecisionTimer: number;
  botBoostTimer: number;
}

export interface ProjectileState {
  id: number;
  ownerId: number;
  ownerTeam: TeamId;
  weaponId: WeaponId | GrenadeId;
  isGrenade: boolean;
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  age: number;
  maxLifetime: number;
  gravityScale: number;
  splashRadius: number;
  directDamage: number;
  splashDamage: number;
  impulse: number;
  selfImpulseScale: number;
  selfDamageScale: number;
  armTime: number;
  bounces: boolean;
  knocksFlag: boolean;
  colorHex: number;
  discShape: boolean;
  midairAccolade: 'BLUE PLATE SPECIAL' | 'AIR MAIL' | 'MORTAR MIDAIR' | null;
  magSize?: number;
  reloadSec?: number;
}

export interface FlagState {
  team: TeamId;
  homePos: Vec3;
  pos: Vec3;
  vel: Vec3;
  carrierId: number | null;
  atHome: boolean;
  returnTimer: number;
  pickupLockTimer: number;
  pickupLockPlayerId: number | null;
  lastThrownById?: number | null;
  lastThrownTeam?: TeamId | null;
  lastThrownAtSec?: number;
}

export interface PickupNugget {
  id: number;
  pos: Vec3;
  vel: Vec3;
  age: number;
  maxAge: number;
}

export interface TargetDrone {
  id: number;
  anchorPos: Vec3;
  pos: Vec3;
  vel: Vec3;
  phase: number;
  orbitRadius: number;
  bobAmp: number;
  radius: number;
  hp: number;
  maxHp: number;
  respawnTimer: number;
}

export interface BaseObjectState {
  id: number;
  team: TeamId;
  kind: BaseObjectKind;
  label: string;
  pos: Vec3;
  radius: number;
  hp: number;
  maxHp: number;
  destructible: boolean;
  powered: boolean;
  yaw: number;
  pitch: number;
  fireCooldown: number;
  autoRecoverTimer: number;
}

export interface VehicleState {
  id: number;
  team: TeamId;
  kind: VehicleKind;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  radius: number;
  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  driverId: number | null;
  fireCooldown: number;
  alive: boolean;
  respawnTimer: number;
  spawnPos: Vec3;
  spawnYaw: number;
}

export interface SimEvent {
  type:
    | 'explosion'
    | 'hit'
    | 'kill'
    | 'accolade'
    | 'flag_grab'
    | 'flag_drop'
    | 'flag_return'
    | 'flag_cap'
    | 'weapon_fire'
    | 'thrust_dash'
    | 'vgs'
    | 'base_destroyed'
    | 'base_repaired'
    | 'resupply'
    | 'vehicle_enter'
    | 'vehicle_exit'
    | 'vehicle_destroyed'
    | 'pickup';
  timeSec: number;
  pos?: Vec3;
  colorHex?: number;
  radius?: number;
  actorId?: number;
  targetId?: number;
  team?: TeamId;
  weaponId?: string;
  label?: string;
  value?: number;
  isDirect?: boolean;
  isMidair?: boolean;
  vgsCode?: string;
  senderHandle?: string;
}

export interface StaticBox {
  id: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  colorHex: number;
  accentHex?: number;
  team?: TeamId;
  kind: 'base' | 'tower' | 'arch' | 'spire' | 'stand' | 'ramp';
  rampDir?: '+z' | '-z' | '+x' | '-x';
}

export interface MapBiomeTheme {
  biome: BiomeKind;
  skyHorizonHex: number;
  skyMidHex: number;
  skyZenithHex: number;
  fogHex: number;
  fogDensity: number;
  sunDir: [number, number, number];
  valleyHex: number;
  midTerrainHex: number;
  peakHex: number;
  rockDarkHex: number;
  rockLightHex: number;
  contourHex: number;
  gridHex: number;
  propType: 'pine' | 'mesa' | 'pylon' | 'cypress' | 'spire';
  mountainBaseHex: number;
  mountainCapHex: number;
}

export interface MapDefinition {
  id: MapId;
  name: string;
  subtitle: string;
  halfExtent: number;
  theme: MapBiomeTheme;
  parTimesMs: { gold: number; silver: number; bronze: number };
  rabbitSpawn: Vec3;
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number): Vec3;
  flagHome: [Vec3, Vec3];
  spawns: [Vec3[], Vec3[]];
  capRoutes: [Vec3[][], Vec3[][]];
  structures: StaticBox[];
  droneAnchors: Vec3[];
}
