import {
  buildBlueskyMatchInvitePost,
  type DiscoveredLobby,
  HostPhysicsWatchdog,
  InputRateLimiter,
  LagCompHistory,
  type LobbyVisibility,
  type PeerSummary,
  QuickPlayMatcher,
  type QuickPlayResult,
  RedundantInputFilter,
  type SessionRole,
  type SessionSnapshot,
  SkyMatchSession,
} from '@mike10010100/skymatch';
import { getMapById } from '../content/maps';
import { SIM_DT } from '../sim/detMath';
import { stepPlayerMovement } from '../sim/movement';
import type {
  ArmorClassId,
  GameModeId,
  MapId,
  PackId,
  PlayerInput,
  SimEvent,
  TeamId,
  WeaponId,
} from '../sim/types';
import { neutralInput } from '../sim/types';
import type { GameWorld } from '../sim/world';
import type { BlueplateAtprotoClient } from '../storage/atprotoClient';
import {
  type BlueplateControlMessage,
  decodeC2HInputBundle,
  decodeH2CSnapshot,
  encodeC2HInputBundle,
  encodeH2CSnapshot,
  makeNetInputFrame,
  type NetInputFrame,
  netInputFrameToPlayerInput,
  type PlayerMetaEntry,
} from './fpsProtocol';
import { ClientPredictionController, RemoteEntityInterpolator } from './prediction';

export interface BlueplateNetCallbacks {
  getWorld: () => GameWorld;
  onGuestApplyMatchConfig: (cfg: {
    mapId: MapId;
    mode: GameModeId;
    seed: number;
    yourPlayerId: number;
    players: PlayerMetaEntry[];
    botsPerTeam?: number;
    basePlayEnabled?: boolean;
    dedicated?: boolean;
  }) => void;
  onRemoteSimEvents: (events: readonly SimEvent[]) => void;
  onRemoteVgs: (msg: {
    code: string;
    text: string;
    scope: 'team' | 'global';
    senderHandle: string;
    team: TeamId;
  }) => void;
  onSessionStateChanged: (status: NetStatusView) => void;
}

export interface NetStatusView {
  role: SessionRole;
  isDedicated: boolean;
  dedicatedUrl: string | null;
  roomId: string;
  lobbyUri: string | null;
  inviteUrl: string | null;
  manualOfferCode: string | null;
  manualAnswerCode: string | null;
  signalingState: string;
  iceWarning: string | null;
  connectedPeerCount: number;
  averageRttMs: number;
  interpDelayMs: number;
  hostAnomalyFlagged: boolean;
  hostAnomalyReason: string | null;
  peers: PeerSummary[];
}

interface HostPeerSlotState {
  slot: number;
  playerId: number;
  handle: string;
  did?: string;
  filter: RedundantInputFilter<NetInputFrame>;
  lastAckedSeq: number;
  latestInput: PlayerInput;
  pendingInputs: NetInputFrame[];
}

const HOST_SNAPSHOT_INTERVAL_MS = 25; // 40 Hz binary world snapshots
const GUEST_INPUT_SEND_INTERVAL_MS = 1000 / 60; // 60 Hz redundant 3-frame input bundles

/**
 * Phase 4 Live 60 Hz Multiplayer Controller built cleanly on `@mike10010100/skymatch`:
 * - Host runs authoritative 120 Hz `GameWorld` + `InputRateLimiter` (anti-speedhack) + `LagCompHistory` + bot hot-swap
 * - Guest runs 0 ms Client-Side Prediction + Smooth Reconciliation + Adaptive Jitter Interpolation + Layer 3 Host Watchdog
 * - Supports Public ATProto Server Browser, Leaderless Quick Play (3s DID auto-merge), `#match=at://...`, and Zero-Login `SKM1:`/`SKMA1:` direct codes!
 */
export class BlueplateNetSession {
  readonly skyMatch: SkyMatchSession;
  readonly quickPlay: QuickPlayMatcher;
  readonly prediction = new ClientPredictionController();
  readonly interpolator = new RemoteEntityInterpolator();
  readonly rateLimiter = new InputRateLimiter({ maxTicksPerSec: 132, maxBurst: 16 });
  readonly lagComp = new LagCompHistory({ maxHistoryMs: 250, maxRewindMs: 160 });
  readonly hostWatchdog = new HostPhysicsWatchdog({
    maxSpeedUnitsPerSec: 185,
    maxTeleportJumpUnits: 60,
    minFireIntervalMs: 70,
    flagThreshold: 5,
  });

  private readonly atproto: BlueplateAtprotoClient;
  private readonly callbacks: BlueplateNetCallbacks;

  private hostPeersBySlot = new Map<number, HostPeerSlotState>();
  private hostSnapSeq = 1;
  private lastHostSnapMs = 0;

  private guestInputSeq = 1;
  private guestRecentFrames: NetInputFrame[] = [];
  private lastGuestSendMs = 0;
  private guestHostPlayerId = 1;
  private guestLastHostAlive = true;

  // Phase 6: Optional Dedicated 16v16 WebSocket Transport (zero NAT, shares exact binary protocol!)
  private dedicatedWs: WebSocket | null = null;
  private dedicatedUrl: string | null = null;
  private dedicatedState = 'Offline';
  private dedicatedRttMs = 0;
  private dedicatedRosterCount = 0;
  private dedicatedPingTimer: ReturnType<typeof setInterval> | null = null;

  private lastSnapshot: SessionSnapshot;

  constructor(atproto: BlueplateAtprotoClient, callbacks: BlueplateNetCallbacks) {
    this.atproto = atproto;
    this.callbacks = callbacks;
    this.quickPlay = new QuickPlayMatcher(atproto.lobbyBrowser, 3000);

    this.skyMatch = new SkyMatchSession({
      gameId: 'blueplate',
      adapter: atproto,
      callbacks: {
        onStateChange: (snap) => {
          this.lastSnapshot = snap;
          this.emitStatus();
        },
        onControlMessage: (fromSlot, payload, peer) => {
          this.handleControlMessage(fromSlot, payload, peer);
        },
        onRealtimeBinary: (fromSlot, buffer) => {
          this.handleRealtimeBinary(fromSlot, buffer);
        },
        onPeerConnected: (peer) => {
          if (this.skyMatch.getRole() === 'host') {
            this.handleHostPeerJoined(peer);
          }
        },
        onPeerDisconnected: (peer) => {
          if (this.skyMatch.getRole() === 'host') {
            this.handleHostPeerLeft(peer);
          }
        },
      },
    });

    this.lastSnapshot = this.skyMatch.getSnapshot();

    // Best-effort cleanup of ephemeral PDS lobby/signal records when closing tab
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => {
        if (this.skyMatch.getRole() !== 'idle') {
          void this.skyMatch.leave();
        }
      });
    }
  }

  getRole(): SessionRole {
    if (this.dedicatedWs !== null) return 'guest';
    return this.skyMatch.getRole();
  }

  isDedicatedActive(): boolean {
    return this.dedicatedWs !== null;
  }

  isMultiplayerActive(): boolean {
    return this.dedicatedWs !== null || this.skyMatch.getRole() !== 'idle';
  }

  getStatus(): NetStatusView {
    const watchdog = this.hostWatchdog.getReport();
    if (this.dedicatedWs !== null) {
      return {
        role: 'guest',
        isDedicated: true,
        dedicatedUrl: this.dedicatedUrl,
        roomId: 'DEDICATED-16v16',
        lobbyUri: null,
        inviteUrl: null,
        manualOfferCode: null,
        manualAnswerCode: null,
        signalingState: this.dedicatedState,
        iceWarning: null,
        connectedPeerCount: Math.max(0, this.dedicatedRosterCount - 1),
        averageRttMs: this.dedicatedRttMs,
        interpDelayMs: this.interpolator.jitter.getRecommendedInterpDelayMs(),
        hostAnomalyFlagged: false,
        hostAnomalyReason: null,
        peers: [
          {
            peerId: 'dedicated-server',
            slot: 0,
            did: 'dedicated-server',
            handle: this.dedicatedUrl ?? 'Dedicated Server',
            isHost: true,
            ready: true,
            connected: this.dedicatedWs.readyState === WebSocket.OPEN,
            rttMs: this.dedicatedRttMs,
            jitterMs: 0,
            packetLoss: 0,
          },
        ],
      };
    }
    return {
      role: this.lastSnapshot.role,
      isDedicated: false,
      dedicatedUrl: null,
      roomId: this.lastSnapshot.roomId,
      lobbyUri: this.lastSnapshot.lobbyUri,
      inviteUrl: this.lastSnapshot.inviteUrl,
      manualOfferCode: this.lastSnapshot.manualOfferCode,
      manualAnswerCode: this.lastSnapshot.manualAnswerCode,
      signalingState: this.lastSnapshot.signalingState,
      iceWarning: this.lastSnapshot.iceWarning,
      connectedPeerCount: this.lastSnapshot.connectedPeerCount,
      averageRttMs: this.lastSnapshot.averageRttMs,
      interpDelayMs: this.interpolator.jitter.getRecommendedInterpDelayMs(),
      hostAnomalyFlagged: watchdog.flagged,
      hostAnomalyReason: watchdog.reasons[watchdog.reasons.length - 1] ?? null,
      peers: this.lastSnapshot.peers,
    };
  }

  private emitStatus(): void {
    this.callbacks.onSessionStateChanged(this.getStatus());
  }

  // ==================== ROOM LIFECYCLE & MATCHMAKING ====================

  async hostAtprotoRoom(opts: {
    mode: GameModeId;
    mapId: MapId;
    visibility: LobbyVisibility;
    region: string;
    title?: string;
    quickPlay?: boolean;
  }): Promise<SessionSnapshot> {
    this.resetNetState();
    const world = this.callbacks.getWorld();
    const snap = await this.skyMatch.hostAtprotoLobby({
      title: opts.title,
      visibility: opts.visibility,
      region: opts.region,
      mode: opts.mode,
      mapId: opts.mapId,
      maxPlayers: opts.mode === 'arena' ? 6 : opts.mode === 'rabbit' ? 8 : 10,
      botCount: world.players.filter((p) => p.isBot).length,
      joinInProgress: true,
      quickPlay: opts.quickPlay,
      inviteBaseUrl:
        typeof window !== 'undefined'
          ? `${window.location.origin}${window.location.pathname}`
          : 'https://blueplate.mike10010100.com/',
    });
    await this.skyMatch.updateLobbyStatus({ status: 'in_match' });
    return snap;
  }

  async runQuickPlay(opts: {
    mode: GameModeId;
    mapId: MapId;
    region: string;
  }): Promise<QuickPlayResult> {
    const id = this.atproto.getIdentity();
    if (!id) {
      throw new Error('Sign in with Bluesky first for ATProto Quick Play (or use Direct Code)');
    }
    this.atproto.lobbyBrowser.startLiveStream();
    return this.quickPlay.findOrHost({
      localDid: id.did,
      filter: {
        gameId: 'blueplate',
        region: opts.region,
        mode: opts.mode,
        onlyOpenSlots: true,
        allowInProgress: true,
      },
      onJoin: async (lobby: DiscoveredLobby) => {
        await this.joinAtprotoRoom(lobby.uri);
      },
      onHost: async () => {
        await this.hostAtprotoRoom({
          mode: opts.mode,
          mapId: opts.mapId,
          visibility: 'public',
          region: opts.region,
          quickPlay: true,
        });
      },
      onAbortHost: async () => {
        await this.leave();
      },
    });
  }

  async joinAtprotoRoom(lobbyUri: string): Promise<SessionSnapshot> {
    this.disconnectDedicatedWs();
    this.resetNetState();
    return this.skyMatch.joinAtprotoLobby(lobbyUri);
  }

  /**
   * Connects cleanly to a headless 16v16 BLUEPLATE Dedicated WebSocket Server (`ws://` / `wss://`),
   * sharing the exact same 0 ms Client-Side Prediction, Adaptive Jitter Interpolation, and zero-GC binary protocol!
   */
  async joinDedicatedServer(
    rawUrl: string,
    opts?: {
      handle?: string;
      tribeTag?: string;
      armorClass?: ArmorClassId;
      pack?: PackId;
      weapons?: [WeaponId, WeaponId];
    },
  ): Promise<void> {
    const url = rawUrl.trim();
    if (!/^wss?:\/\/.+/i.test(url)) {
      throw new Error('Enter a valid ws:// or wss:// dedicated server URL');
    }
    await this.leave();
    this.resetNetState();
    this.dedicatedUrl = url;
    this.dedicatedState = `Connecting to ${url}...`;
    this.dedicatedRttMs = 0;
    this.dedicatedRosterCount = 0;

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.dedicatedWs = ws;
      this.emitStatus();

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          reject(new Error(`Timed out connecting to dedicated server ${url}`));
        }
      }, 8000);

      ws.addEventListener('open', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
        }
        this.dedicatedState = `Connected to Dedicated 16v16 Server (${url})`;
        const id = this.atproto.getIdentity();
        const hello: BlueplateControlMessage = {
          kind: 'ws_hello',
          handle: opts?.handle ?? id?.handle ?? 'Pilot',
          did: id?.did,
          tribeTag: opts?.tribeTag,
          armorClass: opts?.armorClass,
          pack: opts?.pack,
          weapons: opts?.weapons,
        };
        ws.send(JSON.stringify(hello));

        // 2-second RTT ping loop
        this.dedicatedPingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                kind: 'ping',
                t: performance.now(),
              } satisfies BlueplateControlMessage),
            );
          }
        }, 2000);
        ws.send(
          JSON.stringify({ kind: 'ping', t: performance.now() } satisfies BlueplateControlMessage),
        );
        this.emitStatus();
        resolve();
      });

      ws.addEventListener('message', (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          this.handleGuestRealtimeBinary(ev.data, true);
        } else if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data) as Partial<BlueplateControlMessage>;
            if (msg.kind === 'pong' && typeof msg.t === 'number') {
              this.dedicatedRttMs = Math.max(1, Math.round(performance.now() - msg.t));
              this.emitStatus();
              return;
            }
            this.handleGuestControlMessage(msg, 'DEDICATED');
          } catch {
            // ignore malformed JSON
          }
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.disconnectDedicatedWs();
          reject(new Error(`WebSocket connection failed for ${url}`));
        }
      });

      ws.addEventListener('close', () => {
        if (this.dedicatedWs === ws) {
          this.disconnectDedicatedWs();
          this.emitStatus();
        }
      });
    });
  }

  private disconnectDedicatedWs(): void {
    if (this.dedicatedPingTimer) {
      clearInterval(this.dedicatedPingTimer);
      this.dedicatedPingTimer = null;
    }
    if (this.dedicatedWs) {
      const ws = this.dedicatedWs;
      this.dedicatedWs = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'Client left server');
      }
    }
    this.dedicatedUrl = null;
    this.dedicatedState = 'Offline';
    this.dedicatedRttMs = 0;
    this.dedicatedRosterCount = 0;
  }

  async createManualOffer(mode: GameModeId, mapId: MapId): Promise<string> {
    if (this.skyMatch.getRole() !== 'host') {
      this.resetNetState();
    }
    return this.skyMatch.createManualOfferCode({
      mode,
      mapId,
      maxPlayers: mode === 'arena' ? 6 : mode === 'rabbit' ? 8 : 10,
      handleFallback: this.atproto.getIdentity()?.handle ?? 'HOST',
    });
  }

  async acceptManualAnswer(code: string): Promise<void> {
    await this.skyMatch.acceptManualAnswerCode(code);
  }

  async joinManualOffer(code: string): Promise<string> {
    this.resetNetState();
    return this.skyMatch.joinManualOfferCode(code, {
      handleFallback: this.atproto.getIdentity()?.handle ?? 'GUEST',
    });
  }

  async postInviteToBluesky(): Promise<{ uri: string }> {
    const snap = this.skyMatch.getSnapshot();
    if (!snap.inviteUrl || !snap.lobby) {
      throw new Error('Host a live ATProto room first before posting an invite');
    }
    const map = getMapById(snap.lobby.mapId as MapId);
    const post = buildBlueskyMatchInvitePost({
      gameTitle: 'BLUEPLATE',
      modeLabel: snap.lobby.mode.toUpperCase(),
      mapName: map.name,
      playerCount: snap.lobby.playerCount,
      maxPlayers: snap.lobby.maxPlayers,
      inviteUrl: snap.inviteUrl,
    });
    const res = await this.atproto.createRecord('app.bsky.feed.post', {
      text: post.text,
      facets: post.facets,
      createdAt: new Date().toISOString(),
    });
    return { uri: res.uri };
  }

  async leave(): Promise<void> {
    this.disconnectDedicatedWs();
    this.resetNetState();
    await this.skyMatch.leave();
    this.emitStatus();
  }

  // ==================== CONTROL MESSAGES & ROSTER SYNC ====================

  private buildRosterMeta(world: GameWorld): PlayerMetaEntry[] {
    const slotByPlayerId = new Map<number, { slot: number; did?: string }>();
    slotByPlayerId.set(world.localHumanId, {
      slot: 0,
      did: this.atproto.getIdentity()?.did,
    });
    for (const peer of this.hostPeersBySlot.values()) {
      slotByPlayerId.set(peer.playerId, { slot: peer.slot, did: peer.did });
    }
    return world.players.map((p) => {
      const info = slotByPlayerId.get(p.id);
      return {
        id: p.id,
        slot: info?.slot ?? -1,
        handle: p.handle,
        did: info?.did,
        team: p.team,
        isBot: p.isBot,
        armorClass: p.armorClass,
        pack: p.pack,
        weapons: [...p.weapons] as [WeaponId, WeaponId],
      };
    });
  }

  private handleHostPeerJoined(peer: PeerSummary): void {
    const world = this.callbacks.getWorld();
    const joined = world.joinRemoteHuman({
      handle: peer.handle,
    });

    this.hostPeersBySlot.set(peer.slot, {
      slot: peer.slot,
      playerId: joined.id,
      handle: peer.handle,
      did: peer.did,
      filter: new RedundantInputFilter<NetInputFrame>(),
      lastAckedSeq: 0,
      latestInput: neutralInput(joined.yaw, joined.pitch),
      pendingInputs: [],
    });

    const roster = this.buildRosterMeta(world);
    // Send authoritative JIP init packet directly to the new peer
    const jip: BlueplateControlMessage = {
      kind: 'jip_init',
      mapId: world.map.id,
      mode: world.config.mode,
      seed: world.config.seed,
      scoreLimit: world.scoreLimit,
      yourPlayerId: joined.id,
      hostPlayerId: world.localHumanId,
      players: roster,
    };
    this.skyMatch.sendAppControl(jip, peer.slot);

    // Notify everyone else of the updated roster
    this.skyMatch.sendAppControl({
      kind: 'roster_sync',
      players: roster,
    } satisfies BlueplateControlMessage);

    void this.skyMatch.updateLobbyStatus({
      status: 'in_match',
      botCount: world.players.filter((p) => p.isBot).length,
    });
  }

  private handleHostPeerLeft(peer: PeerSummary): void {
    const slotState = this.hostPeersBySlot.get(peer.slot);
    if (!slotState) return;
    this.hostPeersBySlot.delete(peer.slot);
    this.rateLimiter.removeSlot(peer.slot);

    const world = this.callbacks.getWorld();
    world.leaveRemoteHuman(slotState.playerId);

    this.skyMatch.sendAppControl({
      kind: 'roster_sync',
      players: this.buildRosterMeta(world),
    } satisfies BlueplateControlMessage);

    void this.skyMatch.updateLobbyStatus({
      botCount: world.players.filter((p) => p.isBot).length,
    });
  }

  hostBroadcastMatchConfig(world: GameWorld): void {
    if (this.skyMatch.getRole() !== 'host') return;
    // Re-attach all connected peers into the fresh world via seamless bot hot-swap!
    for (const ps of this.hostPeersBySlot.values()) {
      const joined = world.joinRemoteHuman({ handle: ps.handle });
      ps.playerId = joined.id;
      ps.latestInput = neutralInput(joined.yaw, joined.pitch);
      ps.pendingInputs = [];
      ps.filter.reset(-1);
    }

    const roster = this.buildRosterMeta(world);
    for (const ps of this.hostPeersBySlot.values()) {
      this.skyMatch.sendAppControl(
        {
          kind: 'jip_init',
          mapId: world.map.id,
          mode: world.config.mode,
          seed: world.config.seed,
          scoreLimit: world.scoreLimit,
          yourPlayerId: ps.playerId,
          hostPlayerId: world.localHumanId,
          players: roster,
        } satisfies BlueplateControlMessage,
        ps.slot,
      );
    }

    void this.skyMatch.updateLobbyStatus({
      mapId: world.map.id,
      mode: world.config.mode,
      botCount: world.players.filter((p) => p.isBot).length,
    });
  }

  sendLoadoutRequest(armorClass: ArmorClassId, pack: PackId, weapons: [WeaponId, WeaponId]): void {
    if (this.dedicatedWs?.readyState === WebSocket.OPEN) {
      this.dedicatedWs.send(
        JSON.stringify({
          kind: 'loadout_request',
          armorClass,
          pack,
          weapons,
        } satisfies BlueplateControlMessage),
      );
      return;
    }
    if (this.skyMatch.getRole() === 'guest') {
      this.skyMatch.sendAppControl({
        kind: 'loadout_request',
        armorClass,
        pack,
        weapons,
      } satisfies BlueplateControlMessage);
    } else if (this.skyMatch.getRole() === 'host') {
      const world = this.callbacks.getWorld();
      this.skyMatch.sendAppControl({
        kind: 'roster_sync',
        players: this.buildRosterMeta(world),
      } satisfies BlueplateControlMessage);
    }
  }

  sendVgsBroadcast(code: string, text: string, scope: 'team' | 'global'): void {
    if (!this.isMultiplayerActive()) return;
    const h = this.callbacks.getWorld().getHuman();
    const payload: BlueplateControlMessage = {
      kind: 'vgs',
      code,
      text,
      scope,
      senderHandle: h.handle,
      team: h.team,
    };
    if (this.dedicatedWs?.readyState === WebSocket.OPEN) {
      this.dedicatedWs.send(JSON.stringify(payload));
      return;
    }
    this.skyMatch.sendAppControl(payload);
  }

  private handleGuestControlMessage(
    msg: Partial<BlueplateControlMessage>,
    fallbackHandle: string,
  ): void {
    if (msg.kind === 'jip_init' && msg.mapId && msg.mode && typeof msg.yourPlayerId === 'number') {
      this.prediction.reset();
      this.interpolator.reset();
      this.hostWatchdog.reset();
      this.guestHostPlayerId = msg.hostPlayerId ?? 1;
      this.guestLastHostAlive = true;
      if (this.dedicatedWs) {
        this.dedicatedRosterCount = msg.players?.length ?? 0;
        this.emitStatus();
      }
      this.callbacks.onGuestApplyMatchConfig({
        mapId: msg.mapId,
        mode: msg.mode,
        seed: msg.seed ?? 20261227,
        yourPlayerId: msg.yourPlayerId,
        players: msg.players ?? [],
        botsPerTeam: msg.botsPerTeam,
        basePlayEnabled: msg.basePlayEnabled,
        dedicated: msg.dedicated,
      });
    } else if (msg.kind === 'roster_sync' && Array.isArray(msg.players)) {
      if (this.dedicatedWs) {
        this.dedicatedRosterCount = msg.players.length;
      }
      const world = this.callbacks.getWorld();
      for (const entry of msg.players) {
        const pl = world.getPlayerById(entry.id);
        if (pl) {
          pl.handle = entry.handle;
          pl.team = entry.team;
          pl.isBot = entry.isBot;
          pl.isHuman = !entry.isBot;
          pl.armorClass = entry.armorClass;
          pl.pack = entry.pack;
          pl.weapons = [...entry.weapons];
        }
      }
    } else if (msg.kind === 'sim_events' && Array.isArray(msg.events)) {
      // Layer 3 watchdog: track Host fire cadence if Host fired (P2P mode)
      if (!this.dedicatedWs) {
        const nowMs = performance.now();
        for (const ev of msg.events) {
          if (ev.type === 'weapon_fire' && ev.actorId === this.guestHostPlayerId) {
            this.hostWatchdog.observeHostFire(nowMs);
          }
        }
      }
      this.callbacks.onRemoteSimEvents(msg.events);
    } else if (msg.kind === 'vgs' && typeof msg.code === 'string' && typeof msg.text === 'string') {
      this.callbacks.onRemoteVgs({
        code: msg.code,
        text: msg.text,
        scope: msg.scope ?? 'global',
        senderHandle: msg.senderHandle ?? fallbackHandle,
        team: msg.team ?? 0,
      });
    }
  }

  private handleControlMessage(fromSlot: number, raw: unknown, peer: PeerSummary): void {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Partial<BlueplateControlMessage>;
    const role = this.skyMatch.getRole();

    if (role === 'guest') {
      this.handleGuestControlMessage(msg, peer.handle);
      return;
    }

    if (role === 'host') {
      const slotState = this.hostPeersBySlot.get(fromSlot);
      if (!slotState) return;
      if (
        msg.kind === 'loadout_request' &&
        msg.armorClass &&
        msg.pack &&
        Array.isArray(msg.weapons) &&
        msg.weapons.length === 2
      ) {
        const world = this.callbacks.getWorld();
        world.setPlayerLoadout(slotState.playerId, msg.armorClass, msg.pack, [
          msg.weapons[0],
          msg.weapons[1],
        ]);
        this.skyMatch.sendAppControl({
          kind: 'roster_sync',
          players: this.buildRosterMeta(world),
        } satisfies BlueplateControlMessage);
      } else if (
        msg.kind === 'vgs' &&
        typeof msg.code === 'string' &&
        typeof msg.text === 'string'
      ) {
        const world = this.callbacks.getWorld();
        const pl = world.getPlayerById(slotState.playerId);
        const relayMsg: BlueplateControlMessage = {
          kind: 'vgs',
          code: msg.code.slice(0, 8),
          text: msg.text.slice(0, 80),
          scope: msg.scope === 'team' ? 'team' : 'global',
          senderHandle: pl?.handle ?? slotState.handle,
          team: pl?.team ?? 0,
        };
        this.callbacks.onRemoteVgs(relayMsg);
        // Relay VGS to all other connected guests
        for (const other of this.hostPeersBySlot.values()) {
          if (other.slot !== fromSlot) {
            this.skyMatch.sendAppControl(relayMsg, other.slot);
          }
        }
      }
    }
  }

  // ==================== REALTIME 60 HZ BINARY DATA PLANE ====================

  private handleRealtimeBinary(fromSlot: number, buffer: ArrayBuffer): void {
    const nowMs = performance.now();
    const role = this.skyMatch.getRole();

    if (role === 'host') {
      const slotState = this.hostPeersBySlot.get(fromSlot);
      if (!slotState) return;
      const decoded = decodeC2HInputBundle(buffer);
      if (!decoded) return;

      // RedundantInputFilter drops already-processed ticks; InputRateLimiter stops speedhacks!
      const fresh = slotState.filter.acceptBundle(decoded.frames);
      for (const frame of fresh) {
        if (!this.rateLimiter.allow(fromSlot, nowMs, 1)) {
          continue;
        }
        slotState.pendingInputs.push(frame);
        if (slotState.pendingInputs.length > 12) {
          slotState.pendingInputs.shift();
        }
      }
      return;
    }

    if (role === 'guest') {
      this.handleGuestRealtimeBinary(buffer, false);
    }
  }

  private handleGuestRealtimeBinary(buffer: ArrayBuffer, isDedicated: boolean): void {
    const nowMs = performance.now();
    const snap = decodeH2CSnapshot(buffer);
    if (!snap) return;
    if (!this.interpolator.pushSnapshot(snap, nowMs)) return;

    const world = this.callbacks.getWorld();
    const localPlayer = world.getHuman();
    const authSelf = snap.players.find((pl) => pl.id === localPlayer.id);
    if (authSelf) {
      this.prediction.reconcile(
        authSelf,
        snap.lastAckedInputSeq,
        localPlayer,
        world.map,
        world.timeSec,
      );
    }

    // Layer 3 Anti-Cheat (P2P Host Watchdog — dedicated servers are already authoritative!)
    if (!isDedicated) {
      const authHost = snap.players.find((pl) => pl.id === this.guestHostPlayerId);
      if (authHost) {
        const respawned = !this.guestLastHostAlive && authHost.alive;
        this.guestLastHostAlive = authHost.alive;
        if (authHost.alive) {
          const prevFlagged = this.hostWatchdog.getReport().flagged;
          const report = this.hostWatchdog.observeHostPose(
            nowMs,
            authHost.x,
            authHost.y,
            authHost.z,
            respawned,
          );
          if (report.flagged && !prevFlagged) {
            this.emitStatus();
          }
        }
      }
    }
  }

  /**
   * Called on HOST before each 120 Hz `world.step()`:
   * Returns exact authoritative per-player inputs for all connected guests & logs `LagCompHistory`.
   */
  hostCollectRemoteInputs(world: GameWorld, nowMs: number): Map<number, PlayerInput> {
    const map = new Map<number, PlayerInput>();
    for (let i = 0; i < world.players.length; i++) {
      const pl = world.players[i];
      if (!pl.alive) continue;
      this.lagComp.record(pl.id, {
        timeMs: nowMs,
        x: pl.pos.x,
        y: pl.pos.y,
        z: pl.pos.z,
        vx: pl.vel.x,
        vy: pl.vel.y,
        vz: pl.vel.z,
      });
    }

    for (const ps of this.hostPeersBySlot.values()) {
      const nextFrame = ps.pendingInputs.shift();
      if (nextFrame) {
        ps.lastAckedSeq = nextFrame.tick;
        ps.latestInput = netInputFrameToPlayerInput(nextFrame);
      }
      map.set(ps.playerId, ps.latestInput);
    }
    return map;
  }

  /**
   * Called on HOST after each 120 Hz `world.step()`:
   * Relays combat/objective events reliably & streams 40 Hz binary `H2C_SNAPSHOT` per peer.
   */
  hostAfterStep(world: GameWorld, events: readonly SimEvent[], nowMs: number): void {
    if (this.hostPeersBySlot.size === 0) return;

    // 1. Reliable combat/flag/audio events
    if (events.length > 0) {
      this.skyMatch.sendAppControl({
        kind: 'sim_events',
        events: [...events],
      } satisfies BlueplateControlMessage);
    }

    // 2. 40 Hz quantized binary world snapshot tailored with each guest's exact `lastAckedInputSeq`
    if (nowMs - this.lastHostSnapMs >= HOST_SNAPSHOT_INTERVAL_MS) {
      this.lastHostSnapMs = nowMs;
      const snapSeq = this.hostSnapSeq++ & 0xffff;
      for (const ps of this.hostPeersBySlot.values()) {
        const buf = encodeH2CSnapshot({
          world,
          snapSeq,
          serverTimeMs: nowMs,
          lastAckedInputSeq: ps.lastAckedSeq,
        });
        this.skyMatch.sendRealtimeBinary(buf, ps.slot);
      }
    }
  }

  /**
   * Called on GUEST every 120 Hz fixed tick:
   * Predicts local skiing/jet/downjet with 0 ms input lag and buffers recent frames.
   */
  guestStepPrediction(world: GameWorld, rawInput: PlayerInput): void {
    const h = world.getHuman();
    world.tick++;
    world.timeSec += SIM_DT;

    const seq = this.guestInputSeq++;
    const netFrame = makeNetInputFrame(seq, rawInput);
    const quantizedInp = netInputFrameToPlayerInput(netFrame);

    if (h.alive) {
      h.activeSlot = quantizedInp.weaponSlot;
      stepPlayerMovement(h, quantizedInp, world.map, SIM_DT, world.timeSec);
      this.prediction.recordPredictedStep(seq, quantizedInp, h);
    }

    this.guestRecentFrames.push(netFrame);
    if (this.guestRecentFrames.length > 4) {
      this.guestRecentFrames.shift();
    }
  }

  /**
   * Called on GUEST once per frame AFTER fixed-step prediction:
   * Flushes the freshest 4-frame redundant `C2H_INPUT` binary bundle at up to 60 Hz!
   */
  guestFlushInputBundle(nowMs: number): void {
    if (this.guestRecentFrames.length === 0) return;
    if (nowMs - this.lastGuestSendMs >= GUEST_INPUT_SEND_INTERVAL_MS) {
      this.lastGuestSendMs = nowMs;
      const buf = encodeC2HInputBundle(this.guestRecentFrames);
      if (this.dedicatedWs?.readyState === WebSocket.OPEN) {
        this.dedicatedWs.send(buf);
      } else {
        this.skyMatch.sendRealtimeBinary(buf);
      }
    }
  }

  /**
   * Called on GUEST once per rendered frame:
   * Interpolates remote players/flags/projectiles smoothly across adaptive jitter buffer!
   */
  guestRenderFrame(world: GameWorld, frameDt: number, nowMs: number): void {
    this.prediction.decayVisualOffset(frameDt);
    this.interpolator.applyToWorld(world, world.getHuman().id, nowMs);
  }

  private resetNetState(): void {
    this.hostPeersBySlot.clear();
    this.prediction.reset();
    this.interpolator.reset();
    this.hostWatchdog.reset();
    this.guestRecentFrames = [];
    this.guestInputSeq = 1;
    this.lastGuestSendMs = 0;
    this.lastHostSnapMs = 0;
  }
}
