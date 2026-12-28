import type { BotDifficulty, GameModeId, MapId } from '../src/sim/types';
import { BlueplateDedicatedServer } from './dedicatedServer';

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '0.0.0.0';
  const botsPerTeam = Number(process.env.BLUEPLATE_BOTS_PER_TEAM ?? 16);
  const mode = (process.env.BLUEPLATE_MODE as GameModeId | undefined) ?? 'ctf';
  const mapId = (process.env.BLUEPLATE_MAP as MapId | undefined) ?? 'katabatic-spire';
  const botDifficulty = (process.env.BLUEPLATE_BOT_DIFF as BotDifficulty | undefined) ?? 'veteran';
  const basePlayEnabled = process.env.BLUEPLATE_BASE_PLAY !== 'false';
  const title =
    process.env.BLUEPLATE_ROOM_TITLE ?? `BLUEPLATE ${botsPerTeam}v${botsPerTeam} Dedicated`;
  const region = process.env.BLUEPLATE_REGION ?? 'na-east';
  const rconToken = process.env.BLUEPLATE_RCON_TOKEN;

  const identifier = process.env.BLUEPLATE_ATPROTO_IDENTIFIER;
  const appPassword = process.env.BLUEPLATE_ATPROTO_APP_PASSWORD;
  const publicWsUrl = process.env.BLUEPLATE_PUBLIC_WS_URL;

  const server = new BlueplateDedicatedServer({
    port,
    host,
    title,
    region,
    mode,
    mapId,
    botsPerTeam,
    botDifficulty,
    basePlayEnabled,
    rconToken,
    atproto:
      identifier && appPassword && publicWsUrl
        ? {
            identifier,
            appPassword,
            pdsUrl: process.env.BLUEPLATE_ATPROTO_PDS,
            publicWsUrl,
            region,
          }
        : undefined,
  });

  await server.start();
  const h = server.getHealth();
  console.log(
    `[blueplate-server] 120 Hz Dedicated Server online! ws=${server.getWsUrl()} room=${h.roomId} mode=${h.mode} map=${h.mapId} roster=${h.maxPlayers}P (${botsPerTeam}v${botsPerTeam}) basePlay=${h.basePlayEnabled}`,
  );
  if (h.lobbyUri) {
    console.log(`[blueplate-server] Published ATProto Server Browser lobby: ${h.lobbyUri}`);
  }

  const shutdown = async (sig: string) => {
    console.log(`[blueplate-server] Received ${sig}, shutting down cleanly...`);
    await server.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[blueplate-server] Fatal startup error:', err);
  process.exit(1);
});
