import { BrowserOAuthClient, type OAuthSession } from '@atproto/oauth-client-browser';
import {
  type AtprotoRecordAdapter,
  DEFAULT_PUBLIC_APPVIEW,
  LobbyBrowser,
  type SkyMatchIdentity,
  sanitizeAvatarUrl,
  sanitizeHandle,
} from '@mike10010100/skymatch';

export const PROD_CLIENT_METADATA_URL =
  'https://blueplate.mike10010100.com/oauth-client-metadata.json';

/**
 * Pure Client-Side ATProto OAuth 2.1 + DPoP Adapter bridging Bluesky sign-in
 * directly into `@mike10010100/skymatch` (zero backend custody, automatic loopback on 127.0.0.1).
 */
export class BlueplateAtprotoClient implements AtprotoRecordAdapter {
  private client: BrowserOAuthClient | null = null;
  private session: OAuthSession | null = null;
  private identity: SkyMatchIdentity | null = null;
  readonly lobbyBrowser = new LobbyBrowser();

  async init(): Promise<SkyMatchIdentity | null> {
    if (typeof window === 'undefined') return null;
    try {
      const host = window.location.hostname;
      const isLoopback = host === '127.0.0.1' || host === 'localhost';
      if (isLoopback) {
        const port = window.location.port ? `:${window.location.port}` : '';
        const redirectUri = `http://127.0.0.1${port}/`;
        const scope = 'atproto transition:generic';
        const clientId = `http://localhost?redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scope)}`;
        this.client = new BrowserOAuthClient({
          handleResolver: 'https://bsky.social',
          clientMetadata: {
            client_id: clientId,
            client_name: 'BLUEPLATE (Local Dev)',
            client_uri: redirectUri,
            redirect_uris: [redirectUri],
            scope,
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            application_type: 'web',
            dpop_bound_access_tokens: true,
          },
        });
      } else {
        this.client = await BrowserOAuthClient.load({
          clientId: PROD_CLIENT_METADATA_URL,
          handleResolver: 'https://bsky.social',
        });
      }

      const res = await this.client.init();
      if (res?.session) {
        this.session = res.session;
        await this.hydrateProfile(res.session.did);
      }
      return this.identity;
    } catch {
      return null;
    }
  }

  async signIn(rawHandle: string): Promise<void> {
    if (!this.client) await this.init();
    if (!this.client) throw new Error('ATProto OAuth client failed to initialize');
    const clean = sanitizeHandle(rawHandle.replace(/^@/, ''), 64);
    if (!clean) throw new Error('Enter a valid Bluesky handle (e.g. alice.bsky.social)');
    await this.client.signIn(clean);
  }

  async signOut(): Promise<void> {
    if (this.session) {
      await this.session.signOut().catch(() => {});
    }
    this.session = null;
    this.identity = null;
  }

  getIdentity(): SkyMatchIdentity | null {
    return this.identity;
  }

  private async hydrateProfile(did: string): Promise<void> {
    let handle = did;
    let displayName: string | undefined;
    let avatar: string | undefined;
    try {
      const res = await fetch(
        `${DEFAULT_PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
        { signal: AbortSignal.timeout(4500) },
      );
      if (res.ok) {
        const p = (await res.json()) as {
          handle?: string;
          displayName?: string;
          avatar?: string;
        };
        if (p.handle) handle = sanitizeHandle(p.handle, 64);
        if (p.displayName) displayName = sanitizeHandle(p.displayName, 64);
        avatar = sanitizeAvatarUrl(p.avatar);
      }
    } catch {
      // Keep DID fallback
    }
    this.identity = {
      did,
      handle,
      displayName,
      avatar,
      pdsUrl: 'https://bsky.social',
    };
  }

  async createRecord(
    collection: string,
    record: Record<string, unknown>,
  ): Promise<{ uri: string; cid: string; rkey: string }> {
    if (!this.session || !this.identity) {
      throw new Error('Sign in with Bluesky first');
    }
    const res = await this.session.fetchHandler('/xrpc/com.atproto.repo.createRecord', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        repo: this.identity.did,
        collection,
        record: { $type: collection, ...record },
      }),
    });
    if (!res.ok) {
      throw new Error(`PDS createRecord failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as { uri: string; cid: string };
    const rkey = data.uri.split('/').pop() ?? '';
    return { uri: data.uri, cid: data.cid, rkey };
  }

  async putRecord(
    collection: string,
    rkey: string,
    record: Record<string, unknown>,
  ): Promise<{ uri: string; cid: string; rkey: string }> {
    if (!this.session || !this.identity) {
      throw new Error('Sign in with Bluesky first');
    }
    const res = await this.session.fetchHandler('/xrpc/com.atproto.repo.putRecord', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        repo: this.identity.did,
        collection,
        rkey,
        record: { $type: collection, ...record },
      }),
    });
    if (!res.ok) {
      throw new Error(`PDS putRecord failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as { uri: string; cid: string };
    return { uri: data.uri, cid: data.cid, rkey };
  }

  async deleteRecord(collection: string, rkey: string): Promise<void> {
    if (!this.session || !this.identity) return;
    await this.session
      .fetchHandler('/xrpc/com.atproto.repo.deleteRecord', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          repo: this.identity.did,
          collection,
          rkey,
        }),
      })
      .catch(() => {});
  }
}
