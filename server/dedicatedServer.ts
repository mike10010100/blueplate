import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  InputRateLimiter,
  LagCompHistory,
  RedundantInputFilter,
  sanitizeHandle,
} from '@mike10010100/skymatch';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { ALL_MAPS, getMapById } from '../src/content/maps';
import {
  type BlueplateControlMessage,
  decodeC2HInputBundle,
  encodeH2CSnapshot,
  type NetInputFrame,
  netInputFrameToPlayerInput,
  type PlayerMetaEntry,
} from '../src/net/fpsProtocol';
import { SIM_DT } from '../src/sim/detMath';
import {
  type BotDifficulty,
  type GameModeId,
  type MapId,
  neutralInput,
  type PlayerInput,
} from '../src/sim/types';
import { GameWorld } from '../src/sim/world';
import { type DedicatedAtprotoConfig, DedicatedLobbyPublisher } from './atprotoPublisher';

export interface DedicatedServerOptions {
  port?: number;
  host?: string;
  roomId?: string;
  title?: string;
  region?: string;
  mode?: GameModeId;
  mapId?: MapId;
  botsPerTeam?: number; // Default 16 -> true 16v16 (32-player) Tribes 2 warfare!
  botDifficulty?: BotDifficulty;
  basePlayEnabled?: boolean;
  mapRotation?: MapId[];
  snapshotHz?: number;
  rconToken?: string;
  atproto?: DedicatedAtprotoConfig;
}

interface ConnectedClient {
  clientId: number;
  ws: WebSocket;
  playerId: number;
  handle: string;
  did?: string;
  filter: RedundantInputFilter<NetInputFrame>;
  lastAckedSeq: number;
  latestInput: PlayerInput;
  pendingInputs: NetInputFrame[];
}

export interface DedicatedHealthSnapshot {
  ok: boolean;
  version: string;
  roomId: string;
  title: string;
  region: string;
  mode: GameModeId;
  mapId: MapId;
  basePlayEnabled: boolean;
  players: number;
  humans: number;
  bots: number;
  maxPlayers: number;
  tick: number;
  tickRate: number;
  teamScores: [number, number];
  teamPower: [boolean, boolean];
  lobbyUri: string | null;
  uptimeSec: number;
}

const DEFAULT_ROTATION: MapId[] = ALL_MAPS.map((m) => m.id);
const MAX_CONTROL_JSON_BYTES = 16_384;

function rawDataToArrayBuffer(data: RawData): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const buf = Array.isArray(data) ? Buffer.concat(data) : data;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

function timingSafeTokenMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.byteLength !== b.byteLength) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Headless 120 Hz Authoritative Dedicated Server for BLUEPLATE (supports up to 16v16 / 32 players!).
 * Runs the EXACT same deterministic `src/sim/` engine as the browser client, speaks the EXACT same
 * zero-GC binary `C2H_INPUT` / `H2C_SNAPSHOT` protocol, and optionally publishes to the ATProto Server Browser!
 */
export class BlueplateDedicatedServer {
  readonly roomId: string;
  readonly title: string;
  readonly region: string;
  readonly botsPerTeam: number;
  readonly maxPlayers: number;
  readonly snapshotIntervalMs: number;
  readonly mapRotation: MapId[];
  readonly rconToken: string | null;

  private readonly host: string;
  private readonly requestedPort: number;
  private readonly botDifficulty: BotDifficulty;
  private readonly basePlayEnabled: boolean;
  private readonly publisher: DedicatedLobbyPublisher | null;

  private mode: GameModeId;
  private mapId: MapId;
  private rotationIdx = 0;
  private seed = 20261228;
  private world: GameWorld;

  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Map<number, ConnectedClient>();
  private nextClientId = 1;
  private snapSeq = 1;
  private lastSnapMs = 0;
  private lastTickMs = 0;
  private accumulator = 0;
  private matchEndRotateTimer = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private startedAtMs = Date.now();
  private listeningPort = 0;

  readonly rateLimiter = new InputRateLimiter({ maxTicksPerSec: 132, maxBurst: 16 });
  readonly lagComp = new LagCompHistory({ maxHistoryMs: 250, maxRewindMs: 160 });

  constructor(opts: DedicatedServerOptions = {}) {
    this.requestedPort = opts.port ?? 8787;
    this.host = opts.host ?? '0.0.0.0';
    this.roomId = opts.roomId ?? `BP-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    this.title = (opts.title ?? 'BLUEPLATE 16v16 Dedicated CTF').slice(0, 80);
    this.region = opts.region ?? 'na-east';
    this.mode = opts.mode ?? 'ctf';
    this.mapRotation = opts.mapRotation?.length ? [...opts.mapRotation] : [...DEFAULT_ROTATION];
    this.mapId = opts.mapId ?? this.mapRotation[0] ?? 'katabatic-spire';
    this.rotationIdx = Math.max(0, this.mapRotation.indexOf(this.mapId));
    this.botsPerTeam = Math.max(1, Math.min(16, opts.botsPerTeam ?? 16));
    this.maxPlayers = this.mode === 'arena' ? 6 : this.mode === 'rabbit' ? 8 : this.botsPerTeam * 2;
    this.botDifficulty = opts.botDifficulty ?? 'veteran';
    this.basePlayEnabled = opts.basePlayEnabled ?? true;
    this.snapshotIntervalMs = Math.max(16, Math.round(1000 / (opts.snapshotHz ?? 30)));
    this.rconToken = opts.rconToken?.trim() || null;
    this.publisher = opts.atproto ? new DedicatedLobbyPublisher(opts.atproto) : null;

    this.world = this.createFreshWorld();
  }

  private createFreshWorld(): GameWorld {
    const map = getMapById(this.mapId);
    return new GameWorld(
      {
        mode: this.mode,
        botsPerTeam: this.botsPerTeam,
        botDifficulty: this.botDifficulty,
        seed: this.seed,
        basePlayEnabled: this.basePlayEnabled,
        headlessDedicated: true,
      },
      map,
    );
  }

  getPort(): number {
    return this.listeningPort;
  }

  getWsUrl(): string {
    const hostDisplay = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
    return `ws://${hostDisplay}:${this.listeningPort}/ws`;
  }

  getHealth(): DedicatedHealthSnapshot {
    const humans = this.clients.size;
    const bots = this.world.players.filter((p) => p.isBot).length;
    return {
      ok: true,
      version: '0.6.0',
      roomId: this.roomId,
      title: this.title,
      region: this.region,
      mode: this.mode,
      mapId: this.mapId,
      basePlayEnabled: this.basePlayEnabled,
      players: this.world.players.length,
      humans,
      bots,
      maxPlayers: this.maxPlayers,
      tick: this.world.tick,
      tickRate: Math.round(1 / SIM_DT),
      teamScores: [...this.world.teamScores] as [number, number],
      teamPower: [...this.world.teamPower] as [boolean, boolean],
      lobbyUri: this.publisher?.getLobbyUri() ?? null,
      uptimeSec: Math.round((Date.now() - this.startedAtMs) / 1000),
    };
  }

  async start(): Promise<void> {
    this.startedAtMs = Date.now();
    this.httpServer = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: MAX_CONTROL_JSON_BYTES,
    });

    this.wss.on('connection', (ws) => {
      this.handleWsConnection(ws);
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer?.once('error', reject);
      this.httpServer?.listen(this.requestedPort, this.host, () => {
        const addr = this.httpServer?.address();
        if (addr && typeof addr === 'object') {
          this.listeningPort = addr.port;
        }
        resolve();
      });
    });

    this.lastTickMs = performance.now();
    this.lastSnapMs = this.lastTickMs;
    this.accumulator = 0;

    // 120 Hz fixed-timestep simulation loop (4 ms precision wake)
    this.tickTimer = setInterval(() => {
      this.pumpSimLoop();
    }, 4);

    if (this.publisher) {
      await this.publisher.start(() => {
        const h = this.getHealth();
        return {
          roomId: h.roomId,
          title: h.title,
          mode: h.mode,
          mapId: h.mapId,
          humanCount: h.humans,
          botCount: h.bots,
          maxPlayers: h.maxPlayers,
          status: h.humans > 0 ? 'in_match' : 'waiting',
        };
      });
    }
  }

  async stop(): Promise<void> {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.publisher) {
      await this.publisher.stop();
    }
    for (const c of this.clients.values()) {
      c.ws.close(1001, 'Server shutting down');
    }
    this.clients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => this.wss?.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer?.close(() => resolve()));
      this.httpServer = null;
    }
  }

  /**
   * Rotates the live 16v16 arena to a new map/mode, re-attaches all connected human players
   * seamlessly into the fresh world, and broadcasts `match_config` + per-peer `jip_init`.
   */
  rotateMatch(nextMapId?: MapId, nextMode?: GameModeId): { mapId: MapId; mode: GameModeId } {
    if (nextMapId) {
      this.mapId = nextMapId;
      const idx = this.mapRotation.indexOf(nextMapId);
      if (idx >= 0) this.rotationIdx = idx;
    } else {
      this.rotationIdx = (this.rotationIdx + 1) % this.mapRotation.length;
      this.mapId = this.mapRotation[this.rotationIdx] ?? 'katabatic-spire';
    }
    if (nextMode) {
      this.mode = nextMode;
    }
    this.seed = (this.seed + 97) >>> 0;
    this.matchEndRotateTimer = 0;
    this.world = this.createFreshWorld();

    // Re-seat every connected human cleanly into the freshly rotated arena
    for (const c of this.clients.values()) {
      const assigned = this.world.joinRemoteHuman({ handle: c.handle });
      c.playerId = assigned.id;
      c.filter.reset();
      c.pendingInputs = [];
      c.lastAckedSeq = 0;
    }

    const roster = this.buildRosterMeta();
    for (const c of this.clients.values()) {
      this.sendJson(c.ws, {
        kind: 'jip_init',
        mapId: this.mapId,
        mode: this.mode,
        seed: this.seed,
        scoreLimit: this.world.scoreLimit,
        yourPlayerId: c.playerId,
        hostPlayerId: 0,
        players: roster,
        botsPerTeam: this.botsPerTeam,
        basePlayEnabled: this.basePlayEnabled,
        dedicated: true,
      });
    }
    return { mapId: this.mapId, mode: this.mode };
  }

  private buildRosterMeta(): PlayerMetaEntry[] {
    return this.world.players.map((p, idx) => ({
      id: p.id,
      slot: idx,
      handle: p.handle,
      team: p.team,
      isBot: p.isBot,
      armorClass: p.armorClass,
      pack: p.pack,
      weapons: [...p.weapons] as [PlayerMetaEntry['weapons'][0], PlayerMetaEntry['weapons'][1]],
    }));
  }

  private handleWsConnection(ws: WebSocket): void {
    if (this.clients.size >= this.maxPlayers) {
      ws.close(1013, 'Server full');
      return;
    }

    const clientId = this.nextClientId++;
    const defaultHandle = `Pilot-${clientId}`;
    const assigned = this.world.joinRemoteHuman({ handle: defaultHandle });

    const client: ConnectedClient = {
      clientId,
      ws,
      playerId: assigned.id,
      handle: assigned.handle,
      filter: new RedundantInputFilter<NetInputFrame>(),
      lastAckedSeq: 0,
      latestInput: neutralInput(assigned.yaw, assigned.pitch),
      pendingInputs: [],
    };
    this.clients.set(clientId, client);

    const roster = this.buildRosterMeta();
    this.sendJson(ws, {
      kind: 'jip_init',
      mapId: this.mapId,
      mode: this.mode,
      seed: this.seed,
      scoreLimit: this.world.scoreLimit,
      yourPlayerId: assigned.id,
      hostPlayerId: 0,
      players: roster,
      botsPerTeam: this.botsPerTeam,
      basePlayEnabled: this.basePlayEnabled,
      dedicated: true,
    });
    this.broadcastJson({ kind: 'roster_sync', players: roster }, clientId);

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.handleBinaryPacket(client, rawDataToArrayBuffer(data));
      } else {
        this.handleTextPacket(client, data.toString('utf8'));
      }
    });

    ws.on('close', () => {
      this.clients.delete(clientId);
      this.rateLimiter.removeSlot(clientId);
      this.world.leaveRemoteHuman(client.playerId);
      this.broadcastJson({ kind: 'roster_sync', players: this.buildRosterMeta() });
    });

    ws.on('error', () => {
      ws.close();
    });
  }

  private handleBinaryPacket(client: ConnectedClient, buf: ArrayBuffer): void {
    const decoded = decodeC2HInputBundle(buf);
    if (!decoded) return;
    const nowMs = performance.now();
    const fresh = client.filter.acceptBundle(decoded.frames);
    for (const frame of fresh) {
      if (!this.rateLimiter.allow(client.clientId, nowMs, 1)) {
        continue;
      }
      client.pendingInputs.push(frame);
      if (client.pendingInputs.length > 12) {
        client.pendingInputs.shift();
      }
    }
  }

  private handleTextPacket(client: ConnectedClient, rawText: string): void {
    if (rawText.length > MAX_CONTROL_JSON_BYTES) return;
    let msg: BlueplateControlMessage;
    try {
      msg = JSON.parse(rawText) as BlueplateControlMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg.kind !== 'string') return;

    if (msg.kind === 'ping' && typeof msg.t === 'number') {
      this.sendJson(client.ws, {
        kind: 'pong',
        t: msg.t,
        serverTimeMs: Math.round(performance.now()),
      });
      return;
    }

    if (msg.kind === 'ws_hello') {
      const cleanHandle = sanitizeHandle(msg.handle || client.handle, 32) || client.handle;
      const cleanTag = msg.tribeTag
        ? msg.tribeTag
            .toUpperCase()
            .replace(/[^A-Z0-9_-]/g, '')
            .slice(0, 5)
        : '';
      const displayHandle =
        cleanTag && !cleanHandle.startsWith(`[${cleanTag}]`)
          ? `[${cleanTag}] ${cleanHandle}`
          : cleanHandle;
      client.handle = displayHandle;
      client.did = typeof msg.did === 'string' ? msg.did.slice(0, 128) : undefined;
      const pl = this.world.getPlayerById(client.playerId);
      if (pl) {
        pl.handle = displayHandle;
      }
      if (msg.armorClass && msg.pack && Array.isArray(msg.weapons) && msg.weapons.length === 2) {
        this.world.setPlayerLoadout(client.playerId, msg.armorClass, msg.pack, [
          msg.weapons[0],
          msg.weapons[1],
        ]);
      }
      this.broadcastJson({ kind: 'roster_sync', players: this.buildRosterMeta() });
      return;
    }

    if (
      msg.kind === 'loadout_request' &&
      msg.armorClass &&
      msg.pack &&
      Array.isArray(msg.weapons) &&
      msg.weapons.length === 2
    ) {
      this.world.setPlayerLoadout(client.playerId, msg.armorClass, msg.pack, [
        msg.weapons[0],
        msg.weapons[1],
      ]);
      this.broadcastJson({ kind: 'roster_sync', players: this.buildRosterMeta() });
      return;
    }

    if (msg.kind === 'vgs' && typeof msg.code === 'string' && typeof msg.text === 'string') {
      const pl = this.world.getPlayerById(client.playerId);
      const relay: BlueplateControlMessage = {
        kind: 'vgs',
        code: msg.code.slice(0, 8),
        text: msg.text.slice(0, 80),
        scope: msg.scope === 'team' ? 'team' : 'global',
        senderHandle: pl?.handle ?? client.handle,
        team: pl?.team ?? 0,
      };
      this.broadcastJson(relay, client.clientId);
    }
  }

  private pumpSimLoop(): void {
    const nowMs = performance.now();
    const dtSec = Math.min(0.05, Math.max(0, (nowMs - this.lastTickMs) / 1000));
    this.lastTickMs = nowMs;
    this.accumulator += dtSec;

    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < 6) {
      const remoteInputs = new Map<number, PlayerInput>();
      for (let i = 0; i < this.world.players.length; i++) {
        const pl = this.world.players[i];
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

      for (const c of this.clients.values()) {
        const nextFrame = c.pendingInputs.shift();
        if (nextFrame) {
          c.lastAckedSeq = nextFrame.tick;
          c.latestInput = netInputFrameToPlayerInput(nextFrame);
        }
        remoteInputs.set(c.playerId, c.latestInput);
      }

      const events = this.world.step(neutralInput(), SIM_DT, remoteInputs);
      if (events.length > 0 && this.clients.size > 0) {
        this.broadcastJson({ kind: 'sim_events', events });
      }

      if (this.world.matchWinner !== null) {
        this.matchEndRotateTimer += SIM_DT;
        if (this.matchEndRotateTimer >= 5.0) {
          this.rotateMatch();
        }
      }

      this.accumulator -= SIM_DT;
      steps++;
    }

    // Stream tailored 30 Hz binary world snapshots to all connected players
    if (this.clients.size > 0 && nowMs - this.lastSnapMs >= this.snapshotIntervalMs) {
      this.lastSnapMs = nowMs;
      const snapSeq = this.snapSeq++ & 0xffff;
      for (const c of this.clients.values()) {
        if (c.ws.readyState !== WebSocket.OPEN) continue;
        const buf = encodeH2CSnapshot({
          world: this.world,
          snapSeq,
          serverTimeMs: nowMs,
          lastAckedInputSeq: c.lastAckedSeq,
        });
        c.ws.send(Buffer.from(buf));
      }
    }
  }

  private sendJson(ws: WebSocket, msg: BlueplateControlMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcastJson(msg: BlueplateControlMessage, excludeClientId?: number): void {
    const raw = JSON.stringify(msg);
    for (const c of this.clients.values()) {
      if (c.clientId === excludeClientId) continue;
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(raw);
      }
    }
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type, authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url ?? '/';
    if (req.method === 'GET' && (url === '/health' || url === '/')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(this.getHealth()));
      return;
    }

    if (req.method === 'POST' && url === '/rcon') {
      if (!this.rconToken) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'RCON disabled (BLUEPLATE_RCON_TOKEN unset)' }));
        return;
      }
      const auth = req.headers.authorization ?? '';
      const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!provided || !timingSafeTokenMatch(this.rconToken, provided)) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized RCON token' }));
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += b.byteLength;
        if (total > 8192) {
          res.writeHead(413, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Payload too large' }));
          return;
        }
        chunks.push(b);
      }

      let body: {
        command?: string;
        mapId?: MapId;
        mode?: GameModeId;
        text?: string;
        playerId?: number;
      };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof body;
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
        return;
      }

      if (body.command === 'status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(this.getHealth()));
        return;
      }

      if (body.command === 'rotate_map') {
        const rotated = this.rotateMatch(body.mapId, body.mode);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...rotated }));
        return;
      }

      if (body.command === 'say' && typeof body.text === 'string') {
        this.broadcastJson({
          kind: 'vgs',
          code: 'RCON',
          text: body.text.slice(0, 80),
          scope: 'global',
          senderHandle: '[SERVER]',
          team: 0,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (body.command === 'kick' && typeof body.playerId === 'number') {
        for (const c of this.clients.values()) {
          if (c.playerId === body.playerId) {
            c.ws.close(4001, 'Kicked by RCON');
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, kicked: body.playerId }));
            return;
          }
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Player not found' }));
        return;
      }

      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unknown RCON command' }));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }
}
