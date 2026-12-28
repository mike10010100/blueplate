import { createPrivateKey, createPublicKey } from 'node:crypto';

const STAMP_PREFIX = 'BPS1:';
const MAX_BODY_BYTES = 8 * 1024;
const TICKET_TTL_MS = 10 * 60 * 1000;

// Standard ASN.1 PKCS#8 DER prefix for a 32-byte Ed25519 private seed
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (padded.length % 4)) % 4;
  const bin = atob(padded + '='.repeat(pad));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseSeedBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (!/^[0-9a-f]{64}$/i.test(clean)) {
    throw new Error('REFEREE_SIGNING_SEED must be a 64-character hex string (32 bytes)');
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function importKeys(seedHex: string): Promise<{
  ed25519SignKey: CryptoKey;
  ed25519PublicKeyBase64Url: string;
  ticketHmacKey: CryptoKey;
}> {
  const seed = parseSeedBytes(seedHex);
  const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + seed.length);
  pkcs8.set(ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(seed, ED25519_PKCS8_PREFIX.length);

  const ed25519SignKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'Ed25519' },
    false,
    ['sign'],
  );

  const nodePriv = createPrivateKey({ key: Buffer.from(pkcs8), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(nodePriv).export({ format: 'der', type: 'spki' });
  // Last 32 bytes of Ed25519 SPKI are the raw public key bytes
  const rawPub = new Uint8Array(spki.subarray(spki.byteLength - 32));

  const hmacSeed = await crypto.subtle.digest('SHA-256', seed);
  const ticketHmacKey = await crypto.subtle.importKey(
    'raw',
    hmacSeed,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );

  return {
    ed25519SignKey,
    ed25519PublicKeyBase64Url: toBase64Url(rawPub),
    ticketHmacKey,
  };
}

async function readBoundedJson<T>(request: Request): Promise<T> {
  const lenHeader = request.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > MAX_BODY_BYTES) {
    throw new Error('Request payload too large');
  }
  if (!request.body) throw new Error('Missing request body');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) throw new Error('Request payload too large');
        chunks.push(value);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged)) as T;
}

function corsHeaders(env: Env, origin: string | null): Record<string, string> {
  const allowed = env.ALLOWED_ORIGIN || 'https://blueplate.mike10010100.com';
  const allow =
    origin && (origin === allowed || origin.startsWith('http://127.0.0.1:') || origin.startsWith('http://localhost:'))
      ? origin
      : allowed;
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'cache-control': 'no-store',
  };
}

interface StartPayload {
  mapId?: string;
}

interface FinishPayload {
  ticket?: string;
  mapId?: string;
  timeMs?: number;
  stateHash?: string;
}

interface TicketClaims {
  nonce: string;
  mapId: string;
  startedAtMs: number;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const headers = corsHeaders(env, request.headers.get('origin'));

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    try {
      if (!env.REFEREE_SIGNING_SEED) {
        console.error(JSON.stringify({ message: 'missing REFEREE_SIGNING_SEED secret', path: url.pathname }));
        return Response.json(
          { error: 'Referee Worker signing seed is not configured' },
          { status: 503, headers },
        );
      }

      const keys = await importKeys(env.REFEREE_SIGNING_SEED);

      if (request.method === 'GET' && url.pathname === '/v1/pubkey') {
        return Response.json(
          { alg: 'Ed25519', pubkey: keys.ed25519PublicKeyBase64Url },
          { status: 200, headers },
        );
      }

      if (request.method === 'POST' && url.pathname === '/v1/start') {
        const body = await readBoundedJson<StartPayload>(request);
        const mapId = typeof body.mapId === 'string' && /^[a-z0-9-]{2,48}$/.test(body.mapId) ? body.mapId : null;
        if (!mapId) {
          return Response.json({ error: 'Invalid mapId' }, { status: 400, headers });
        }

        const claims: TicketClaims = {
          nonce: crypto.randomUUID(),
          mapId,
          startedAtMs: Date.now(),
        };
        const payloadBytes = new TextEncoder().encode(JSON.stringify(claims));
        const mac = new Uint8Array(
          await crypto.subtle.sign('HMAC', keys.ticketHmacKey, payloadBytes),
        );
        const ticket = `${toBase64Url(payloadBytes)}.${toBase64Url(mac)}`;

        console.log(JSON.stringify({ message: 'issued_start_ticket', mapId, nonce: claims.nonce }));
        return Response.json({ ticket, startedAtMs: claims.startedAtMs }, { status: 200, headers });
      }

      if (request.method === 'POST' && url.pathname === '/v1/finish') {
        const body = await readBoundedJson<FinishPayload>(request);
        if (
          typeof body.ticket !== 'string' ||
          typeof body.mapId !== 'string' ||
          typeof body.timeMs !== 'number' ||
          !Number.isFinite(body.timeMs) ||
          body.timeMs < 1000 ||
          body.timeMs > 600_000 ||
          typeof body.stateHash !== 'string' ||
          !/^[0-9a-f]{16}$/i.test(body.stateHash)
        ) {
          return Response.json({ error: 'Malformed finish payload' }, { status: 400, headers });
        }

        const parts = body.ticket.split('.');
        if (parts.length !== 2) {
          return Response.json({ error: 'Invalid ticket format' }, { status: 400, headers });
        }

        const payloadBytes = fromBase64Url(parts[0]);
        const providedMac = fromBase64Url(parts[1]);
        const expectedMac = new Uint8Array(
          await crypto.subtle.sign('HMAC', keys.ticketHmacKey, payloadBytes),
        );

        // Constant-time fixed-length SHA-256 comparison
        const [providedDigest, expectedDigest] = await Promise.all([
          crypto.subtle.digest('SHA-256', providedMac),
          crypto.subtle.digest('SHA-256', expectedMac),
        ]);
        if (!crypto.subtle.timingSafeEqual(providedDigest, expectedDigest)) {
          return Response.json({ error: 'Ticket signature invalid' }, { status: 403, headers });
        }

        const claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as TicketClaims;
        const nowMs = Date.now();
        const wallClockMs = nowMs - claims.startedAtMs;
        const maxDriftMs = Number(env.MAX_CLOCK_DRIFT_MS || '1500');

        if (claims.mapId !== body.mapId) {
          return Response.json({ error: 'Ticket mapId mismatch' }, { status: 400, headers });
        }
        if (wallClockMs < 0 || wallClockMs > TICKET_TTL_MS) {
          return Response.json({ error: 'Ticket expired' }, { status: 400, headers });
        }
        if (wallClockMs + maxDriftMs < body.timeMs) {
          return Response.json(
            { error: 'Real-time pacing check failed (finished faster than wall clock)' },
            { status: 422, headers },
          );
        }

        const stampBody = {
          v: 1,
          mapId: body.mapId,
          timeMs: Math.round(body.timeMs),
          stateHash: body.stateHash.toLowerCase(),
          wallClockMs,
          issuedAtMs: nowMs,
        };
        const stampBytes = new TextEncoder().encode(JSON.stringify(stampBody));
        const sig = new Uint8Array(
          await crypto.subtle.sign('Ed25519', keys.ed25519SignKey, stampBytes),
        );
        const refereeStamp = `${STAMP_PREFIX}${toBase64Url(stampBytes)}.${toBase64Url(sig)}`;

        console.log(
          JSON.stringify({
            message: 'issued_referee_stamp',
            mapId: body.mapId,
            timeMs: stampBody.timeMs,
            wallClockMs,
          }),
        );
        return Response.json(
          { refereeStamp, pubkey: keys.ed25519PublicKeyBase64Url },
          { status: 200, headers },
        );
      }

      return Response.json({ error: 'Not found' }, { status: 404, headers });
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'referee_worker_error',
          path: url.pathname,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return Response.json({ error: 'Internal referee error' }, { status: 500, headers });
    }
  },
} satisfies ExportedHandler<Env>;
