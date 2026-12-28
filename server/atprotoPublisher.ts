import { type LobbyRecord, type LobbyVisibility, sanitizeHandle } from '@mike10010100/skymatch';

const LOBBY_COLLECTION = 'com.mike10010100.skymatch.lobby';

export interface DedicatedAtprotoConfig {
  identifier: string;
  appPassword: string;
  pdsUrl?: string;
  publicWsUrl: string;
  region: string;
  visibility?: LobbyVisibility;
}

export interface DedicatedLobbyMetrics {
  roomId: string;
  title: string;
  mode: string;
  mapId: string;
  humanCount: number;
  botCount: number;
  maxPlayers: number;
  status: 'waiting' | 'in_match' | 'ending';
}

/**
 * Publishes and heartbeats a Dedicated 16v16 Server's `com.mike10010100.skymatch.lobby`
 * record with `transport: "dedicated-ws"` + `serverUrl` so community servers automatically
 * appear inside the in-game ATProto Server Browser!
 */
export class DedicatedLobbyPublisher {
  private readonly cfg: DedicatedAtprotoConfig;
  private readonly pdsUrl: string;
  private accessJwt: string | null = null;
  private did: string | null = null;
  private handle = 'dedicated.blueplate';
  private lobbyRkey: string | null = null;
  private lobbyUri: string | null = null;
  private createdAtIso = new Date().toISOString();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private getMetrics: (() => DedicatedLobbyMetrics) | null = null;

  constructor(cfg: DedicatedAtprotoConfig) {
    this.cfg = cfg;
    this.pdsUrl = (cfg.pdsUrl ?? 'https://bsky.social').replace(/\/+$/, '');
  }

  getLobbyUri(): string | null {
    return this.lobbyUri;
  }

  async start(getMetrics: () => DedicatedLobbyMetrics): Promise<string | null> {
    this.getMetrics = getMetrics;
    try {
      await this.authenticate();
      await this.upsertLobby();
      this.heartbeatTimer = setInterval(() => {
        void this.upsertLobby().catch((err) => {
          console.warn('[dedicated-atproto] heartbeat failed:', err);
        });
      }, 30_000);
      return this.lobbyUri;
    } catch (err) {
      console.warn('[dedicated-atproto] lobby publishing disabled:', err);
      return null;
    }
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.accessJwt && this.did && this.lobbyRkey) {
      try {
        await fetch(`${this.pdsUrl}/xrpc/com.atproto.repo.deleteRecord`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.accessJwt}`,
          },
          body: JSON.stringify({
            repo: this.did,
            collection: LOBBY_COLLECTION,
            rkey: this.lobbyRkey,
          }),
          signal: AbortSignal.timeout(4000),
        });
      } catch {
        // Best-effort cleanup on shutdown
      }
    }
    this.lobbyRkey = null;
    this.lobbyUri = null;
  }

  private async authenticate(): Promise<void> {
    const res = await fetch(`${this.pdsUrl}/xrpc/com.atproto.server.createSession`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identifier: this.cfg.identifier,
        password: this.cfg.appPassword,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`ATProto createSession failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as {
      accessJwt: string;
      did: string;
      handle: string;
    };
    this.accessJwt = data.accessJwt;
    this.did = data.did;
    this.handle = sanitizeHandle(data.handle, 64);
    this.createdAtIso = new Date().toISOString();
  }

  private async upsertLobby(): Promise<void> {
    if (!this.accessJwt || !this.did || !this.getMetrics) return;
    const m = this.getMetrics();
    const now = Date.now();
    const record: LobbyRecord = {
      gameId: 'blueplate',
      protocolVersion: '1',
      roomId: m.roomId,
      title: m.title.slice(0, 80),
      hostHandle: this.handle,
      visibility: this.cfg.visibility ?? 'public',
      transport: 'dedicated-ws',
      serverUrl: this.cfg.publicWsUrl,
      region: this.cfg.region,
      mode: m.mode,
      mapId: m.mapId,
      playerCount: m.humanCount,
      maxPlayers: m.maxPlayers,
      botCount: m.botCount,
      joinInProgress: true,
      status: m.status,
      quickPlay: true,
      createdAt: this.createdAtIso,
      heartbeatAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 120_000).toISOString(),
    };

    const rkey = this.lobbyRkey ?? `ded-${m.roomId.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const res = await fetch(`${this.pdsUrl}/xrpc/com.atproto.repo.putRecord`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.accessJwt}`,
      },
      body: JSON.stringify({
        repo: this.did,
        collection: LOBBY_COLLECTION,
        rkey,
        record: { $type: LOBBY_COLLECTION, ...record },
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      throw new Error(`ATProto putRecord lobby failed (HTTP ${res.status})`);
    }
    const out = (await res.json()) as { uri: string };
    this.lobbyRkey = rkey;
    this.lobbyUri = out.uri;
  }
}
