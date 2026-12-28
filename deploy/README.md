# Deploying BLUEPLATE Dedicated 16v16 Servers & `skybase` Micro-AppView

BLUEPLATE runs **100% serverless out of the box** (static GitHub Pages + ATProto PDS + WebRTC P2P via `@mike10010100/skymatch`), and scales horizontally with two optional self-hosted components:

## 1. Community 16v16 Dedicated Server (`server/`)

Runs the exact same pure deterministic **120 Hz `src/sim/` engine** in Node over WebSocket — supporting up to **32 players (16v16 CTF/TDM)** with full *Tribes 2* Base Play, Vehicles, automatic skiing bot backfill, RCON map rotation, and zero NAT/ICE headaches.

### Run Locally
```bash
# Default 16v16 CTF on Katabatic Spire (ws://127.0.0.1:8787/ws)
npm run server

# Custom 16v16 server with RCON & live ATProto Server Browser listing
PORT=8787 \
BLUEPLATE_ROOM_TITLE="US-East 16v16 Tribes 2 Classic" \
BLUEPLATE_REGION=na-east \
BLUEPLATE_BOTS_PER_TEAM=16 \
BLUEPLATE_RCON_TOKEN="change-me-strong-token" \
BLUEPLATE_PUBLIC_WS_URL="wss://us-east.blueplate.example.com/ws" \
BLUEPLATE_ATPROTO_IDENTIFIER="server-bot.bsky.social" \
BLUEPLATE_ATPROTO_APP_PASSWORD="xxxx-xxxx-xxxx-xxxx" \
npm run server
```

### HTTP Endpoints
- `GET /health` — Live JSON status (`players`, `humans`, `bots`, `maxPlayers`, `mapId`, `teamScores`, `teamPower`, `tickRate`, `lobbyUri`).
- `POST /rcon` — Authenticated Bearer RCON (`Authorization: Bearer $BLUEPLATE_RCON_TOKEN`):
  - `{"command": "status"}`
  - `{"command": "rotate_map", "mapId": "sunburst-canyon", "mode": "ctf"}`
  - `{"command": "say", "text": "Map rotating in 10 seconds!"}`
  - `{"command": "kick", "playerId": 12}`

### Docker
```bash
# From parent directory holding both blueplate/ and skymatch/
docker build -f blueplate/deploy/Dockerfile.server -t blueplate-server .
docker run -d --name blueplate-16v16 -p 8787:8787 \
  -e BLUEPLATE_BOTS_PER_TEAM=16 \
  -e BLUEPLATE_RCON_TOKEN="strong-secret" \
  blueplate-server
```

## 2. Optional `skybase` Micro-AppView (`deploy/skybase.toml`)

Subscribes to the public Bluesky Jetstream to index `skymatch.lobby`, `blueplate.route`, `blueplate.map`, and `blueplate.tribe` into a local SQLite read cache for instant filtered Server Browser & leaderboard lookups at high player scale. Because every record lives on players' own PDSs, the AppView holds zero custody and can be rebuilt from scratch at any time.
