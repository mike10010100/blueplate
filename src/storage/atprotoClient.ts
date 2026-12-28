import {
  createSkyMatchRecordAdapter,
  SkyGameAtprotoClient,
} from '@mike10010100/skygame-atproto/client';
import {
  type AtprotoRecordAdapter,
  LobbyBrowser,
  type SkyMatchIdentity,
} from '@mike10010100/skymatch';

export const PROD_CLIENT_METADATA_URL =
  'https://blueplate.mike10010100.com/oauth-client-metadata.json';

const APP_PASS_SESSION_KEY = 'blueplate_atproto_pds_session_v1';
const OAUTH_ACTIVE_KEY = 'blueplate_atproto_oauth_active_v1';

/**
 * Pure Client-Side ATProto OAuth 2.1 + DPoP & App Password Adapter built on
 * `@mike10010100/skygame-atproto/client` and bridged directly into `@mike10010100/skymatch`
 * (zero backend custody, WebKit IDB recovery, SSRF-guarded PDS resolution, and TTL-cached
 * follow/follower/blocklist filtering).
 */
export class BlueplateAtprotoClient extends SkyGameAtprotoClient implements AtprotoRecordAdapter {
  readonly lobbyBrowser = new LobbyBrowser();
  private readonly matchAdapter: AtprotoRecordAdapter;

  constructor() {
    super({
      appPassSessionStorageKey: APP_PASS_SESSION_KEY,
      oauthActiveStorageKey: OAUTH_ACTIVE_KEY,
      clientMetadataPath: './oauth-client-metadata.json',
    });
    this.matchAdapter = createSkyMatchRecordAdapter(this);
  }

  async signIn(rawHandle: string): Promise<void> {
    await this.signInWithOAuth(rawHandle);
  }

  getIdentity(): SkyMatchIdentity | null {
    return this.matchAdapter.getIdentity();
  }

  createRecord(
    collection: string,
    record: Record<string, unknown>,
  ): Promise<{ uri: string; cid: string; rkey: string }> {
    return this.matchAdapter.createRecord(collection, record);
  }

  putRecord(
    collection: string,
    rkey: string,
    record: Record<string, unknown>,
  ): Promise<{ uri: string; cid: string; rkey: string }> {
    return this.putCustomRecord(collection, rkey, record);
  }

  deleteRecord(collection: string, rkey: string): Promise<void> {
    return this.matchAdapter.deleteRecord(collection, rkey);
  }

  getFollowDids(): Promise<Set<string>> {
    return this.matchAdapter.getFollowDids?.() ?? Promise.resolve(new Set());
  }

  getFollowerDids(): Promise<Set<string>> {
    return this.matchAdapter.getFollowerDids?.() ?? Promise.resolve(new Set());
  }

  getBlockedDids(): Promise<Set<string>> {
    return this.matchAdapter.getBlockedDids?.() ?? Promise.resolve(new Set());
  }
}
