# BLUEPLATE

> **High-velocity browser 3D FPS-Z** combining everything fans love from *Tribes: Ascend*, *Tribes 2*, and *Fallen Empire: Legions* — powered by deterministic 120 Hz skiing physics, procedural Three.js + Web Audio, and decentralized ATProto matchmaking via [`@mike10010100/skymatch`](../skymatch).

**Target Domain:** `https://blueplate.mike10010100.com/`

## Phase 0–2 Features (Implemented)

- **120 Hz Deterministic Skiing & Flight Core (`src/sim/`):**
  - Smooth $C^2$ analytical alpine bowls (**Katabatic Spire**) with zero polygon-edge snagging.
  - Frictionless **Skiing** (`Space`), **Jetpack** (`RMB`), **Toggleable *Legions* Downjet Pack** (`Shift`/`Ctrl` to slam into bowls for blistering downhill acceleration!), **Thrust Pack** (`Q`/`E`), and **Shield Pack**.
  - True **50% projectile velocity inheritance**, **Spinfusor Disc-Jumping**, **Impact Nitron** cap-route impulses & flag-knocking, and midair **BLUE PLATE SPECIAL / AIR MAIL** detection.
- **3 Weight Classes & Iconic Arsenal:**
  - **Light (Pathfinder):** Light Spinfusor, Bolt Launcher, Chaingun, Phase Rail Rifle, Impact Nitron, Downjet / Thrust / Energy Packs.
  - **Medium (Soldier):** Spinfusor Mk-IX, Bolt Launcher, Chaingun, Frag Grenade, Energy / Downjet / Shield Packs.
  - **Heavy (Juggernaut):** Devastator Spinfusor, parabolic bouncing **Fusion Mortar**, Chaingun, Shield / Downjet / Energy Packs.
- **VGS Voice Quick-Chat (`V`):** Authentic nested Tribes voice tree (`VGS` *Shazbot!*, `VGW` *Woohoo!*, `VGTG` *I am the greatest!*, `VFF` *I have the flag!*, etc.) with radio chirp + optional voice callouts.
- **Skiing-Capable AI Bots & Modes:** 5v5 **CTF** (with Cappers, Chasers, Duelists, and Heavy-on-Flag bots + midair Flag Passing on `F`), 5v5 **TDM**, and **Solo Practice Drones**.
- **ATProto OAuth 2.1 + `skymatch` Integration:** Zero-custody Bluesky sign-in (`https://blueplate.mike10010100.com/oauth-client-metadata.json` + automatic `127.0.0.1` local loopback) wired into the decentralized `skymatch` Server Browser.

## Local Development & Verification

```bash
npm install
npm run dev          # Opens on http://127.0.0.1:5173/
npm run check        # Typecheck + Biome lint + Vitest unit tests + headless sim invariants + production build
npm run verify:browser  # Live headless Chromium WebGL + HUD + VGS E2E test
```
