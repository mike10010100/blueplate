import { afterEach, describe, expect, it } from 'vitest';
import { type RawData, WebSocket } from 'ws';
import { BlueplateDedicatedServer } from '../server/dedicatedServer';
import {
  type BlueplateControlMessage,
  type DecodedWorldSnapshot,
  decodeH2CSnapshot,
  encodeC2HInputBundle,
  makeNetInputFrame,
} from '../src/net/fpsProtocol';
import { neutralInput } from '../src/sim/types';
import {
  buildTribeScrimPostPayload,
  formatTribeCallsign,
  normalizeTribeDraft,
} from '../src/storage/atprotoTribes';

function toArrayBuffer(data: RawData): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const buf = Array.isArray(data) ? Buffer.concat(data) : data;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

describe('Phase 6: 16v16 Dedicated Server, RCON & ATProto Tribes', () => {
  let activeServer: BlueplateDedicatedServer | null = null;

  afterEach(async () => {
    if (activeServer) {
      await activeServer.stop();
      activeServer = null;
    }
  });

  it('normalizes ATProto Tribes, formats [TAG] callsigns, and computes exact UTF-8 scrim facets', () => {
    const draft = normalizeTribeDraft({
      tag: 'shaz!!',
      name: 'Shazbot Vanguard',
      motto: 'Midair discs only',
      primaryHex: '#38e8ff',
      accentHex: '#ff365d',
      emblem: 'wings',
    });
    expect(draft.tag).toBe('SHAZ');
    expect(draft.emblem).toBe('wings');
    expect(formatTribeCallsign('mike.bsky.social', draft)).toBe('[SHAZ] mike.bsky.social');
    // Idempotent if prefix already exists
    expect(formatTribeCallsign('[SHAZ] mike.bsky.social', draft)).toBe('[SHAZ] mike.bsky.social');
    expect(formatTribeCallsign('mike.bsky.social', null)).toBe('mike.bsky.social');

    const scrim = buildTribeScrimPostPayload({
      tribe: draft,
      tribeUri: 'at://did:plc:abc123/com.mike10010100.blueplate.tribe/3kxyz',
      mapName: 'Katabatic Spire',
    });
    const enc = new TextEncoder();
    const bytes = enc.encode(scrim.text);
    const facet = scrim.facets[0];
    expect(facet).toBeDefined();
    const sliced = new TextDecoder().decode(
      bytes.slice(facet.index.byteStart, facet.index.byteEnd),
    );
    expect(sliced).toBe(facet.features[0].uri);
    expect(sliced).toContain('#tribe=');
  });

  it('runs a live 16v16 (32-player) Dedicated Server with bot hot-swap, binary snapshots, VGS relay, and RCON', async () => {
    const rconToken = 'phase6-test-rcon-secret';
    const srv = new BlueplateDedicatedServer({
      port: 0,
      host: '127.0.0.1',
      title: 'Test 16v16 Katabatic',
      mode: 'ctf',
      mapId: 'katabatic-spire',
      botsPerTeam: 16,
      basePlayEnabled: true,
      rconToken,
      snapshotHz: 40,
    });
    activeServer = srv;
    await srv.start();

    const baseHttp = `http://127.0.0.1:${srv.getPort()}`;
    const health0 = await (await fetch(`${baseHttp}/health`)).json();
    expect(health0.ok).toBe(true);
    expect(health0.maxPlayers).toBe(32);
    expect(health0.players).toBe(32);
    expect(health0.humans).toBe(0);
    expect(health0.bots).toBe(32);

    // Connect two live WebSocket pilots
    const c1Msgs: BlueplateControlMessage[] = [];
    const c2Msgs: BlueplateControlMessage[] = [];
    const c1Snaps: DecodedWorldSnapshot[] = [];

    const openClient = (
      msgs: BlueplateControlMessage[],
      snaps?: DecodedWorldSnapshot[],
    ): Promise<WebSocket> =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(srv.getWsUrl());
        ws.on('message', (raw, isBinary) => {
          if (isBinary) {
            const snap = decodeH2CSnapshot(toArrayBuffer(raw));
            if (snap && snaps) snaps.push(snap);
          } else {
            msgs.push(JSON.parse(raw.toString('utf8')) as BlueplateControlMessage);
          }
        });
        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
      });

    const ws1 = await openClient(c1Msgs, c1Snaps);
    const ws2 = await openClient(c2Msgs);

    // Send ws_hello with Tribe tags & ping
    ws1.send(
      JSON.stringify({
        kind: 'ws_hello',
        handle: 'alice.bsky.social',
        tribeTag: 'DS',
      } satisfies BlueplateControlMessage),
    );
    ws2.send(
      JSON.stringify({
        kind: 'ws_hello',
        handle: 'bob.bsky.social',
        tribeTag: 'BE',
      } satisfies BlueplateControlMessage),
    );
    ws1.send(JSON.stringify({ kind: 'ping', t: 1234 } satisfies BlueplateControlMessage));

    // Wait briefly for jip_init, pong, and initial 32-player snapshot
    await new Promise((r) => setTimeout(r, 120));

    const jip1 = c1Msgs.find((m) => m.kind === 'jip_init');
    expect(jip1).toBeDefined();
    if (jip1?.kind === 'jip_init') {
      expect(jip1.players.length).toBe(32);
      expect(jip1.dedicated).toBe(true);
      expect(jip1.botsPerTeam).toBe(16);
    }
    expect(c1Msgs.some((m) => m.kind === 'pong' && m.t === 1234)).toBe(true);

    const health2 = await (await fetch(`${baseHttp}/health`)).json();
    expect(health2.humans).toBe(2);
    expect(health2.bots).toBe(30);
    expect(health2.players).toBe(32);

    // Stream binary 60 Hz skiing input from client 1 and verify authoritative 32-player H2C_SNAPSHOT ack!
    for (let seq = 1; seq <= 8; seq++) {
      const frame = makeNetInputFrame(seq, {
        ...neutralInput(0, -0.05),
        moveForward: 1,
        ski: true,
        jet: seq > 4,
      });
      ws1.send(Buffer.from(encodeC2HInputBundle([frame])));
      await new Promise((r) => setTimeout(r, 18));
    }
    await new Promise((r) => setTimeout(r, 120));

    const latestSnap = c1Snaps[c1Snaps.length - 1];
    expect(latestSnap).toBeDefined();
    expect(latestSnap.players.length).toBe(32);
    expect(latestSnap.lastAckedInputSeq).toBeGreaterThanOrEqual(4);

    // Relay VGS Shazbot! from client 1 -> client 2
    ws1.send(
      JSON.stringify({
        kind: 'vgs',
        code: 'VGS',
        text: 'Shazbot!',
        scope: 'global',
        senderHandle: '[DS] alice.bsky.social',
        team: 0,
      } satisfies BlueplateControlMessage),
    );
    await new Promise((r) => setTimeout(r, 80));
    expect(
      c2Msgs.some(
        (m) =>
          m.kind === 'vgs' && m.text === 'Shazbot!' && m.senderHandle === '[DS] alice.bsky.social',
      ),
    ).toBe(true);

    // RCON rejects missing/invalid Bearer token (401)
    const unauth = await fetch(`${baseHttp}/rcon`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' },
      body: JSON.stringify({ command: 'rotate_map', mapId: 'sunburst-canyon' }),
    });
    expect(unauth.status).toBe(401);

    // RCON rotates live 16v16 arena to sunburst-canyon & broadcasts fresh jip_init!
    const rotRes = await fetch(`${baseHttp}/rcon`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${rconToken}` },
      body: JSON.stringify({ command: 'rotate_map', mapId: 'sunburst-canyon' }),
    });
    expect(rotRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    expect(c1Msgs.some((m) => m.kind === 'jip_init' && m.mapId === 'sunburst-canyon')).toBe(true);

    // Disconnect both clients -> instant skiing bot backfill back to 32 bots / 0 humans!
    ws1.close();
    ws2.close();
    await new Promise((r) => setTimeout(r, 100));
    const healthAfter = await (await fetch(`${baseHttp}/health`)).json();
    expect(healthAfter.humans).toBe(0);
    expect(healthAfter.bots).toBe(32);
    expect(healthAfter.players).toBe(32);
  });
});
