import { ARMOR_CLASSES, GRENADES, getEffectiveMaxEnergy, WEAPONS } from '../content/loadouts';
import { computeBotInput } from './ai';
import { buildBaseObjectsForMap, stepBaseObjects } from './baseObjects';
import {
  type CombatContext,
  dropPlayerFlag,
  spawnWeaponProjectile,
  stepDrones,
  stepFlags,
  stepNuggets,
  stepProjectiles,
  stepRabbitFlag,
  throwGrenade,
} from './combat';
import { clamp, DetRng, dist3, SIM_DT } from './detMath';
import { stepPlayerMovement } from './movement';
import { KATABATIC_SPIRE } from './terrain';
import type {
  ArmorClassId,
  BaseObjectState,
  BotDifficulty,
  BotRole,
  FlagState,
  GameModeId,
  MapDefinition,
  PackId,
  PickupNugget,
  PlayerInput,
  PlayerState,
  ProjectileState,
  SimEvent,
  TargetDrone,
  TeamId,
  VehicleState,
  WeaponId,
} from './types';
import { neutralInput } from './types';
import { buildVehiclesForMap, stepVehicles, tryTogglePlayerVehicle } from './vehicles';

export interface WorldConfig {
  mode: GameModeId;
  botsPerTeam: number;
  botDifficulty: BotDifficulty;
  seed: number;
  humanHandle: string;
  humanClass: ArmorClassId;
  humanPack?: PackId;
  humanWeapons?: [WeaponId, WeaponId];
  inheritanceOverride?: number;
  basePlayEnabled?: boolean;
  /** Headless 16v16 dedicated server mode: spawns pure balanced bot rosters with no local human slot. */
  headlessDedicated?: boolean;
}

const BOT_NAMES: Record<TeamId, string[]> = {
  0: ['Valkyrie', 'Zephyr', 'Glacier', 'Cobalt', 'Strider', 'Frostbite', 'Arcadia', 'Nimbus'],
  1: ['Viper', 'Cinder', 'Kestrel', 'Crimson', 'Havoc', 'Talon', 'Scorch', 'Raptor'],
};

const ROLE_ROTATION: BotRole[] = ['capper', 'chaser', 'raider', 'hof', 'tech', 'duelist'];
const ROLE_CLASS: Record<BotRole, ArmorClassId> = {
  capper: 'light',
  chaser: 'light',
  duelist: 'medium',
  raider: 'medium',
  tech: 'medium',
  hof: 'heavy',
};

export class GameWorld {
  readonly map: MapDefinition;
  readonly config: WorldConfig;
  readonly rng: DetRng;

  tick = 0;
  timeSec = 0;
  players: PlayerState[] = [];
  projectiles: ProjectileState[] = [];
  flags: [FlagState, FlagState];
  drones: TargetDrone[] = [];
  baseObjects: BaseObjectState[] = [];
  vehicles: VehicleState[] = [];
  nuggets: PickupNugget[] = [];
  teamPower: [boolean, boolean] = [true, true];
  teamScores: [number, number] = [0, 0];
  scoreLimit = 5;
  matchWinner: TeamId | null = null;
  rabbitHolderId: number | null = null;
  rabbitWinnerHandle: string | null = null;
  events: SimEvent[] = [];

  private nextProjId = 1;
  private nextNuggetId = 1;
  private nextPlayerId = 1;
  private lastBotVgsSec = -10;
  private prevInteractByPlayer = new Map<number, boolean>();
  localHumanId = 1;

  constructor(config: Partial<WorldConfig> = {}, map: MapDefinition = KATABATIC_SPIRE) {
    this.map = map;
    this.config = {
      mode: config.mode ?? 'ctf',
      botsPerTeam: config.botsPerTeam ?? 5,
      botDifficulty: config.botDifficulty ?? 'veteran',
      seed: config.seed ?? 1337,
      humanHandle: config.humanHandle ?? 'PLAYER',
      humanClass: config.humanClass ?? 'light',
      humanPack: config.humanPack,
      humanWeapons: config.humanWeapons,
      inheritanceOverride: config.inheritanceOverride,
      basePlayEnabled: config.basePlayEnabled ?? (config.mode === 'ctf' || config.mode === 'tdm'),
      headlessDedicated: config.headlessDedicated ?? false,
    };
    if (this.config.headlessDedicated) {
      this.localHumanId = -1;
    }
    this.rng = new DetRng(this.config.seed);
    this.scoreLimit =
      this.config.mode === 'ctf'
        ? 5
        : this.config.mode === 'arena'
          ? 15
          : this.config.mode === 'rabbit'
            ? 150
            : 25;

    this.flags = [this.makeFlag(0), this.makeFlag(1)];
    if (this.config.mode === 'rabbit') {
      this.flags[1].homePos = { ...this.map.rabbitSpawn };
      this.flags[1].pos = { ...this.map.rabbitSpawn };
    }
    this.setupEntities();
  }

  private makeFlag(team: TeamId): FlagState {
    const home = this.map.flagHome[team];
    return {
      team,
      homePos: { ...home },
      pos: { ...home },
      vel: { x: 0, y: 0, z: 0 },
      carrierId: null,
      atHome: true,
      returnTimer: 0,
      pickupLockTimer: 0,
      pickupLockPlayerId: null,
    };
  }

  private setupEntities(): void {
    this.players = [];
    this.projectiles = [];
    this.drones = [];
    this.baseObjects = [];
    this.vehicles = [];
    this.nuggets = [];
    this.teamPower = [true, true];
    this.teamScores = [0, 0];
    this.matchWinner = null;
    this.rabbitHolderId = null;
    this.rabbitWinnerHandle = null;
    this.prevInteractByPlayer.clear();

    if (
      this.config.basePlayEnabled &&
      (this.config.mode === 'ctf' || this.config.mode === 'tdm' || this.config.mode === 'sandbox')
    ) {
      this.baseObjects = buildBaseObjectsForMap(this.map);
      this.vehicles = buildVehiclesForMap(this.map, this.baseObjects);
    }

    const honorWeapons = (cls: ArmorClassId): [WeaponId, WeaponId] =>
      cls === 'heavy'
        ? ['heavy_spinfusor', 'heavy_spinfusor']
        : cls === 'medium'
          ? ['spinfusor', 'bolt_launcher']
          : ['light_spinfusor', 'bolt_launcher'];

    // Local human player is ID 1 on Team 0 unless running as a headless dedicated 16v16 server!
    if (!this.config.headlessDedicated) {
      const human = this.createPlayer({
        handle: this.config.humanHandle,
        team: 0,
        isHuman: true,
        armorClass: this.config.humanClass,
        pack: this.config.humanPack,
        weapons:
          this.config.mode === 'arena'
            ? honorWeapons(this.config.humanClass)
            : this.config.humanWeapons,
        botRole: 'capper',
        spawnIdx: 0,
      });
      this.players.push(human);
    }

    if (this.config.mode === 'timetrial') {
      // Solo Flag-Route Time Trial: pure player + Enemy Flag -> Home Stand!
      return;
    }

    if (this.config.mode === 'sandbox') {
      this.drones = this.map.droneAnchors.map((anchor, idx) => ({
        id: idx + 1,
        anchorPos: { ...anchor },
        pos: { ...anchor },
        vel: { x: 0, y: 0, z: 0 },
        phase: idx * 0.9,
        orbitRadius: 16 + (idx % 3) * 8,
        bobAmp: 4.5 + (idx % 2) * 3.5,
        radius: 2.0,
        hp: 700,
        maxHp: 700,
        respawnTimer: 0,
      }));
      return;
    }

    if (this.config.mode === 'rabbit') {
      // 8-player Free-For-All Rabbit (human + 7 agile hunting bots, or 8 bots on dedicated)
      const rabbitBots = this.config.headlessDedicated ? 8 : 7;
      for (let i = 0; i < rabbitBots; i++) {
        const cls: ArmorClassId = i % 3 === 0 ? 'medium' : 'light';
        this.players.push(
          this.createPlayer({
            handle: `[BOT] ${BOT_NAMES[1][i % BOT_NAMES[1].length]}`,
            team: 1,
            isHuman: false,
            armorClass: cls,
            pack: 'downjet',
            botRole: 'capper',
            spawnIdx: i + 1,
          }),
        );
      }
      return;
    }

    // Spawn balanced bot teams (3v3 for Honor Arena, up to 16v16 = 32 players for CTF/TDM!)
    const count = this.config.mode === 'arena' ? 3 : clamp(this.config.botsPerTeam, 1, 16);
    const dsStart = this.config.headlessDedicated ? 0 : 1;
    for (let i = dsStart; i < count; i++) {
      const role = ROLE_ROTATION[i % ROLE_ROTATION.length];
      const cls: ArmorClassId = this.config.mode === 'arena' ? 'light' : ROLE_CLASS[role];
      const baseName = BOT_NAMES[0][i % BOT_NAMES[0].length];
      const suffix = i >= BOT_NAMES[0].length ? ` ${Math.floor(i / BOT_NAMES[0].length) + 1}` : '';
      this.players.push(
        this.createPlayer({
          handle: `[BOT] ${baseName}${suffix}`,
          team: 0,
          isHuman: false,
          armorClass: cls,
          weapons: this.config.mode === 'arena' ? honorWeapons(cls) : undefined,
          botRole: role,
          spawnIdx: i,
        }),
      );
    }
    for (let i = 0; i < count; i++) {
      const role = ROLE_ROTATION[i % ROLE_ROTATION.length];
      const cls: ArmorClassId = this.config.mode === 'arena' ? 'light' : ROLE_CLASS[role];
      const baseName = BOT_NAMES[1][i % BOT_NAMES[1].length];
      const suffix = i >= BOT_NAMES[1].length ? ` ${Math.floor(i / BOT_NAMES[1].length) + 1}` : '';
      this.players.push(
        this.createPlayer({
          handle: `[BOT] ${baseName}${suffix}`,
          team: 1,
          isHuman: false,
          armorClass: cls,
          weapons: this.config.mode === 'arena' ? honorWeapons(cls) : undefined,
          botRole: role,
          spawnIdx: i,
        }),
      );
    }
  }

  private createPlayer(opts: {
    handle: string;
    team: TeamId;
    isHuman: boolean;
    armorClass: ArmorClassId;
    pack?: PackId;
    weapons?: [WeaponId, WeaponId];
    botRole: BotRole;
    spawnIdx: number;
  }): PlayerState {
    const spec = ARMOR_CLASSES[opts.armorClass];
    const pack = opts.pack ?? spec.defaultPack;
    const weapons: [WeaponId, WeaponId] = opts.weapons
      ? [...opts.weapons]
      : [...spec.defaultWeapons];
    const spawns = this.map.spawns[opts.team];
    const sp = spawns[opts.spawnIdx % spawns.length];
    const faceYaw = opts.team === 0 ? 0 : Math.PI; // Team 0 (+Z) looks -Z; Team 1 (-Z) looks +Z
    const maxEnergy = getEffectiveMaxEnergy(spec, pack);

    return {
      id: this.nextPlayerId++,
      handle: opts.handle,
      team: opts.team,
      isHuman: opts.isHuman,
      isBot: !opts.isHuman,
      botRole: opts.botRole,
      armorClass: opts.armorClass,
      pack,
      weapons,
      activeSlot: 0,
      grenadeType: spec.defaultGrenade,
      grenadeAmmo: GRENADES[spec.defaultGrenade].maxAmmo,
      pos: { ...sp },
      vel: { x: 0, y: 0, z: 0 },
      yaw: faceYaw,
      pitch: -0.04,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      energy: maxEnergy,
      maxEnergy,
      energyRegenTimer: 0,
      hpRegenTimer: 0,
      grounded: false,
      skiing: false,
      jetting: false,
      downjetting: false,
      shieldActive: false,
      thrustCooldown: 0,
      fireCooldown: 0,
      grenadeCooldown: 0,
      ammoInMag: [WEAPONS[weapons[0]].magSize ?? 999, WEAPONS[weapons[1]].magSize ?? 999],
      reloadTimer: 0,
      alive: true,
      respawnTimer: 0,
      carryingFlagTeam: null,
      vehicleId: null,
      lastResupplySec: -999,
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
      botRouteIdx: opts.spawnIdx % 3,
      botWaypointIdx: 0,
      botTargetId: null,
      botStrafeDir: opts.spawnIdx % 2 === 0 ? 1 : -1,
      botDecisionTimer: 0,
      botBoostTimer: 1.5 + (opts.spawnIdx % 4) * 0.9,
    };
  }

  getHuman(): PlayerState {
    return this.players.find((p) => p.id === this.localHumanId) ?? this.players[0];
  }

  getPlayerById(id: number): PlayerState | undefined {
    return this.players.find((p) => p.id === id);
  }

  setPlayerLoadout(
    playerId: number,
    armorClass: ArmorClassId,
    pack: PackId,
    weapons?: [WeaponId, WeaponId],
  ): void {
    const p = this.getPlayerById(playerId);
    if (!p) return;
    const spec = ARMOR_CLASSES[armorClass];
    p.armorClass = armorClass;
    p.pack = spec.allowedPacks.includes(pack) ? pack : spec.defaultPack;
    if (this.config.mode === 'arena') {
      p.weapons =
        armorClass === 'heavy'
          ? ['heavy_spinfusor', 'heavy_spinfusor']
          : armorClass === 'medium'
            ? ['spinfusor', 'bolt_launcher']
            : ['light_spinfusor', 'bolt_launcher'];
    } else {
      p.weapons = weapons ? [...weapons] : [...spec.defaultWeapons];
    }
    p.grenadeType = spec.defaultGrenade;
    p.grenadeAmmo = GRENADES[spec.defaultGrenade].maxAmmo;
    p.maxHp = spec.maxHp;
    p.hp = spec.maxHp;
    p.maxEnergy = getEffectiveMaxEnergy(spec, p.pack);
    p.energy = p.maxEnergy;
    p.shieldActive = false;
    p.activeSlot = 0;
    p.ammoInMag = [WEAPONS[p.weapons[0]].magSize ?? 999, WEAPONS[p.weapons[1]].magSize ?? 999];
    p.reloadTimer = 0;
  }

  setHumanLoadout(armorClass: ArmorClassId, pack: PackId, weapons?: [WeaponId, WeaponId]): void {
    this.setPlayerLoadout(this.getHuman().id, armorClass, pack, weapons);
  }

  /**
   * Seamless Phase 4 Bot Hot-Swap:
   * When a human peer Joins-in-Progress, balances team human counts and swaps an existing skiing bot
   * directly into the human peer's slot (or adds a new slot in sandbox/empty rooms).
   */
  joinRemoteHuman(opts: {
    handle: string;
    armorClass?: ArmorClassId;
    pack?: PackId;
    weapons?: [WeaponId, WeaponId];
    preferredTeam?: TeamId;
  }): PlayerState {
    let targetTeam: TeamId;
    if (this.config.mode === 'rabbit') {
      targetTeam = 1;
    } else if (opts.preferredTeam !== undefined) {
      targetTeam = opts.preferredTeam;
    } else {
      const dsHumans = this.players.filter((p) => p.team === 0 && p.isHuman).length;
      const beHumans = this.players.filter((p) => p.team === 1 && p.isHuman).length;
      targetTeam = beHumans <= dsHumans ? 1 : 0;
    }

    const cls = opts.armorClass ?? 'light';
    const existingBot = this.players.find((p) => p.isBot && p.team === targetTeam);
    if (existingBot) {
      existingBot.handle = opts.handle;
      existingBot.isHuman = true;
      existingBot.isBot = false;
      this.setPlayerLoadout(
        existingBot.id,
        cls,
        opts.pack ?? ARMOR_CLASSES[cls].defaultPack,
        opts.weapons,
      );
      this.respawnPlayer(existingBot);
      return existingBot;
    }

    const created = this.createPlayer({
      handle: opts.handle,
      team: targetTeam,
      isHuman: true,
      armorClass: cls,
      pack: opts.pack,
      weapons: opts.weapons,
      botRole: 'duelist',
      spawnIdx: this.players.length,
    });
    this.players.push(created);
    return created;
  }

  /**
   * Seamless Phase 4 Bot Backfill:
   * When a remote human disconnects, converts their slot back into a skiing AI bot so match teams stay balanced.
   */
  leaveRemoteHuman(playerId: number): PlayerState | null {
    const p = this.getPlayerById(playerId);
    if (!p || p.id === this.localHumanId) return null;
    if (this.config.mode === 'sandbox' || this.config.mode === 'timetrial') {
      this.players = this.players.filter((pl) => pl.id !== playerId);
      return null;
    }
    const pool = BOT_NAMES[p.team];
    p.handle = `[BOT] ${pool[playerId % pool.length]}`;
    p.isHuman = false;
    p.isBot = true;
    p.carryingFlagTeam = null;
    this.respawnPlayer(p);
    return p;
  }

  respawnPlayer(p: PlayerState): void {
    const spec = ARMOR_CLASSES[p.armorClass];
    const spawns = this.map.spawns[p.team];
    const idx = Math.floor(this.rng.next() * spawns.length);
    const sp = spawns[idx];
    p.pos = { ...sp };
    p.vel = { x: 0, y: 0, z: 0 };
    p.yaw = p.team === 0 ? 0 : Math.PI;
    p.pitch = -0.04;
    p.hp = spec.maxHp;
    p.maxHp = spec.maxHp;
    p.maxEnergy = getEffectiveMaxEnergy(spec, p.pack);
    p.energy = p.maxEnergy;
    p.grenadeAmmo = GRENADES[p.grenadeType].maxAmmo;
    p.energyRegenTimer = 0;
    p.hpRegenTimer = 0;
    p.fireCooldown = 0;
    p.grenadeCooldown = 0;
    p.thrustCooldown = 0;
    p.ammoInMag = [WEAPONS[p.weapons[0]].magSize ?? 999, WEAPONS[p.weapons[1]].magSize ?? 999];
    p.reloadTimer = 0;
    p.shieldActive = false;
    p.alive = true;
    p.respawnTimer = 0;
    p.carryingFlagTeam = null;
    if (p.vehicleId != null) {
      const oldV = this.vehicles.find((vh) => vh.id === p.vehicleId);
      if (oldV && oldV.driverId === p.id) oldV.driverId = null;
      p.vehicleId = null;
    }
    p.botWaypointIdx = 0;
    p.botRouteIdx = Math.floor(this.rng.next() * this.map.capRoutes[p.team].length);
  }

  step(
    humanInput: PlayerInput,
    dt = SIM_DT,
    remoteHumanInputs?: ReadonlyMap<number, PlayerInput>,
  ): SimEvent[] {
    this.tick++;
    this.timeSec += dt;
    const frameEvents: SimEvent[] = [];

    const ctx: CombatContext = {
      map: this.map,
      players: this.players,
      projectiles: this.projectiles,
      flags: this.flags,
      drones: this.drones,
      baseObjects: this.baseObjects,
      vehicles: this.vehicles,
      nuggets: this.nuggets,
      events: frameEvents,
      timeSec: this.timeSec,
      freeForAll: this.config.mode === 'rabbit',
      inheritanceOverride: this.config.inheritanceOverride,
      nextProjectileId: () => this.nextProjId++,
      nextNuggetId: () => this.nextNuggetId++,
      onPlayerKilled: (victim, killer, weaponId, isMidair) => {
        const wasRabbit = this.config.mode === 'rabbit' && victim.carryingFlagTeam !== null;
        const victimHadOwnTeamFlag =
          this.config.mode === 'ctf' && killer !== null && victim.carryingFlagTeam === killer.team;
        victim.alive = false;
        victim.deaths++;
        victim.killStreak = 0;
        victim.lastKilledBy = killer?.id ?? null;
        victim.lastKilledWeapon = weaponId;
        victim.lastKilledAtSec = this.timeSec;
        victim.respawnTimer = this.config.mode === 'arena' ? 2.2 : 3.2;

        // Drop glowing collectible Ammo/Health Nugget on elimination!
        if (this.config.mode !== 'timetrial') {
          this.nuggets.push({
            id: this.nextNuggetId++,
            pos: { x: victim.pos.x, y: victim.pos.y + 1.2, z: victim.pos.z },
            vel: { x: victim.vel.x * 0.25, y: 7.5, z: victim.vel.z * 0.25 },
            age: 0,
            maxAge: 16,
          });
        }

        if (victim.carryingFlagTeam !== null) {
          dropPlayerFlag(victim, ctx, wasRabbit ? 14 : 4);
        }
        if (victim.vehicleId != null) {
          const oldV = this.vehicles.find((vh) => vh.id === victim.vehicleId);
          if (oldV && oldV.driverId === victim.id) oldV.driverId = null;
          victim.vehicleId = null;
        }
        if (killer) {
          killer.kills++;
          killer.killStreak++;
          if (this.config.mode === 'rabbit') {
            killer.score += wasRabbit ? 25 : 5;
          } else {
            killer.score += isMidair ? 350 : 150;
          }
          if (this.config.mode === 'tdm') {
            this.teamScores[killer.team]++;
          } else if (this.config.mode === 'arena') {
            // Honor-Fusor Arena: midair direct kills score +2, ground kills score +1!
            this.teamScores[killer.team] += isMidair ? 2 : 1;
          }

          if (victimHadOwnTeamFlag) {
            killer.score += 200;
            frameEvents.push({
              type: 'accolade',
              timeSec: this.timeSec,
              actorId: killer.id,
              targetId: victim.id,
              label: 'FLAG DEFENDER',
              pos: { ...victim.pos },
            });
          } else if (weaponId === 'fusion_mortar' && dist3(killer.pos, victim.pos) >= 75) {
            killer.score += 250;
            frameEvents.push({
              type: 'accolade',
              timeSec: this.timeSec,
              actorId: killer.id,
              targetId: victim.id,
              label: 'ARTILLERY SHOT',
              value: Math.round(dist3(killer.pos, victim.pos)),
              pos: { ...victim.pos },
            });
          }

          if (killer.killStreak === 3 || killer.killStreak === 5 || killer.killStreak === 8) {
            frameEvents.push({
              type: 'accolade',
              timeSec: this.timeSec,
              actorId: killer.id,
              label:
                killer.killStreak === 8
                  ? 'UNSTOPPABLE'
                  : killer.killStreak === 5
                    ? 'RAMPAGE'
                    : 'KILLING SPREE',
              value: killer.killStreak,
              pos: { ...killer.pos },
            });
          }
        }
        frameEvents.push({
          type: 'kill',
          timeSec: this.timeSec,
          actorId: killer?.id,
          targetId: victim.id,
          weaponId,
          isMidair,
          pos: { ...victim.pos },
        });
      },
    };

    // 1. Step all players (human + skiing AI bots) & collect active inputs for vehicles/base repair
    const activeInputsByPlayer = new Map<number, PlayerInput>();
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      if (!p.alive) {
        p.respawnTimer -= dt;
        if (p.respawnTimer <= 0) {
          this.respawnPlayer(p);
        }
        continue;
      }

      if (p.fireCooldown > 0) p.fireCooldown = Math.max(0, p.fireCooldown - dt);
      if (p.grenadeCooldown > 0) p.grenadeCooldown = Math.max(0, p.grenadeCooldown - dt);
      if (p.reloadTimer > 0) {
        p.reloadTimer = Math.max(0, p.reloadTimer - dt);
        if (p.reloadTimer <= 0) {
          const spec = WEAPONS[p.weapons[p.activeSlot]];
          p.ammoInMag[p.activeSlot] = spec.magSize ?? 999;
        }
      }

      // Classic Tribes passive health regeneration out of combat
      if (p.hp < p.maxHp) {
        if (p.hpRegenTimer > 0) {
          p.hpRegenTimer = Math.max(0, p.hpRegenTimer - dt);
        } else {
          p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.14 * dt);
        }
      }

      const input =
        p.id === this.localHumanId
          ? humanInput
          : p.isHuman
            ? (remoteHumanInputs?.get(p.id) ?? neutralInput(p.yaw, p.pitch))
            : computeBotInput(
                p,
                this.players,
                this.flags,
                this.map,
                this.config.mode,
                this.config.botDifficulty,
                this.rng,
                dt,
                this.baseObjects,
                this.vehicles,
                this.timeSec,
              );

      activeInputsByPlayer.set(p.id, input);

      // Rising-edge Interact [E] -> Mount / Dismount nearest Tribes 2 Vehicle!
      const curInteract = Boolean(input.interact);
      const prevInteract = this.prevInteractByPlayer.get(p.id) ?? false;
      this.prevInteractByPlayer.set(p.id, curInteract);
      if (curInteract && !prevInteract && this.vehicles.length > 0) {
        tryTogglePlayerVehicle(p, this.vehicles, ctx);
      }

      // Flag throw / midair pass!
      if (input.throwFlag && p.carryingFlagTeam !== null) {
        dropPlayerFlag(p, ctx, 24);
      }

      // Skip on-foot movement/weapons while piloting a vehicle (handled by stepVehicles!)
      if (p.vehicleId != null) {
        continue;
      }

      // Weapon slot switch
      p.activeSlot = input.weaponSlot;

      // Shield toggle edge handling (only toggle for human via explicit input; bots manage directly)
      if (p.isHuman && input.packActivate && p.pack === 'shield') {
        p.shieldActive = !p.shieldActive;
      }

      stepPlayerMovement(p, input, this.map, dt, this.timeSec, frameEvents);

      if (input.fire) {
        spawnWeaponProjectile(p, ctx);
      }
      if (input.grenade) {
        throwGrenade(p, ctx);
      }
    }

    // 1.5 Step Tribes 2 Base Infrastructure (Generators, Turrets, Sensors, Inventory Pads) & Vehicles!
    if (this.baseObjects.length > 0) {
      stepBaseObjects(
        dt,
        this.baseObjects,
        this.teamPower,
        this.players,
        this.vehicles,
        activeInputsByPlayer,
        ctx,
      );
    }
    if (this.vehicles.length > 0) {
      stepVehicles(
        dt,
        this.vehicles,
        this.players,
        activeInputsByPlayer,
        this.teamPower,
        this.map,
        ctx,
      );
    }

    // 2. Step floating practice drones & collectible health/ammo nuggets
    if (this.drones.length > 0) {
      stepDrones(dt, this.timeSec, this.drones);
    }
    if (this.nuggets.length > 0) {
      stepNuggets(dt, this.nuggets, this.players, this.map, this.timeSec, frameEvents);
    }

    // 3. Step projectiles, splash impulse & combat hits
    stepProjectiles(dt, ctx);

    // 4. Step Flags (CTF, Time Trial, or Golden Rabbit!)
    if (this.config.mode === 'ctf' || this.config.mode === 'timetrial') {
      stepFlags(dt, this.flags, this.players, this.map, this.teamScores, this.timeSec, frameEvents);
    } else if (this.config.mode === 'rabbit') {
      this.rabbitHolderId = stepRabbitFlag(
        dt,
        this.flags[1],
        this.players,
        this.map,
        this.timeSec,
        frameEvents,
      );
      // Mirror human score vs top bot score into teamScores for top HUD display
      const humanScore = Math.floor(this.getHuman().score);
      let topBotScore = 0;
      let leader = this.getHuman();
      for (const pl of this.players) {
        if (pl.score > leader.score) leader = pl;
        if (pl.id !== this.localHumanId && pl.score > topBotScore) {
          topBotScore = Math.floor(pl.score);
        }
      }
      this.teamScores = [humanScore, topBotScore];
      if (leader.score >= this.scoreLimit && !this.rabbitWinnerHandle) {
        this.rabbitWinnerHandle = leader.handle;
        this.matchWinner = leader.team;
      }
    }

    // Check win condition (CTF / TDM / Arena)
    if (
      (this.config.mode === 'ctf' || this.config.mode === 'tdm' || this.config.mode === 'arena') &&
      this.matchWinner === null
    ) {
      if (this.teamScores[0] >= this.scoreLimit) this.matchWinner = 0;
      else if (this.teamScores[1] >= this.scoreLimit) this.matchWinner = 1;
    }

    // Throttled contextual bot VGS radio chatter (>= 4.5s spacing)
    if (this.timeSec - this.lastBotVgsSec >= 4.5 && frameEvents.length > 0) {
      for (let i = 0; i < frameEvents.length; i++) {
        const ev = frameEvents[i];
        let vgsCode = '';
        let vgsText = '';
        let speaker: PlayerState | undefined;
        if (ev.type === 'flag_grab' && this.config.mode === 'ctf' && ev.actorId !== undefined) {
          const grabber = this.getPlayerById(ev.actorId);
          if (grabber?.isBot) {
            speaker = grabber;
            vgsCode = 'VFF';
            vgsText = 'I have the flag!';
          } else if (grabber?.isHuman) {
            speaker = this.players.find((pl) => pl.isBot && pl.team !== grabber.team && pl.alive);
            vgsCode = 'VFR';
            vgsText = 'Retrieve our flag!';
          }
        } else if (
          ev.type === 'accolade' &&
          ev.label === 'BLUE PLATE SPECIAL' &&
          ev.actorId === this.localHumanId
        ) {
          speaker = this.players.find((pl) => pl.isBot && pl.id !== ev.actorId);
          if (speaker) {
            const isTarget = speaker.id === ev.targetId;
            vgsCode = isTarget ? 'VGS' : 'VGCN';
            vgsText = isTarget ? 'Shazbot!' : 'Nice shot!';
          }
        } else if (ev.type === 'base_destroyed' && ev.label?.includes('GENERATOR')) {
          speaker = this.players.find((pl) => pl.isBot && pl.id === ev.actorId);
          if (speaker) {
            vgsCode = 'VBG';
            vgsText = 'Enemy generator destroyed!';
          }
        } else if (ev.type === 'base_repaired' && ev.label?.includes('GENERATOR')) {
          speaker = this.players.find((pl) => pl.isBot && pl.id === ev.actorId);
          if (speaker) {
            vgsCode = 'VGR';
            vgsText = 'Our generator is repaired!';
          }
        }
        if (speaker && vgsCode) {
          this.lastBotVgsSec = this.timeSec;
          frameEvents.push({
            type: 'vgs',
            timeSec: this.timeSec,
            actorId: speaker.id,
            team: speaker.team,
            vgsCode,
            senderHandle: speaker.handle,
            label: vgsText,
          });
          break;
        }
      }
    }

    this.events = frameEvents;
    return frameEvents;
  }
}
