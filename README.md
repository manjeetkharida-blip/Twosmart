# Grand Castle Autonomous Minecraft Bot (v3.0)

An ultra-intelligent, fully autonomous Mineflayer bot engineered for long-term survival, spatial memory, cave escape, terrain leveling, and massive castle construction with a 100-chest single-item vault.

## Core Intelligence & Modules

- **Persistent Spatial Memory (`brain.js`)**: Atomic-save JSON memory (`brain.json` + `.bak` recovery) storing spawn, discovered villages, castle plot bounds, Royal Bedroom bed, all 4 Watch Towers, dedicated Quarry, Forest, Farm, Overworld/Nether portals, 60 surface breadcrumbs, death coordinates, remembered ore veins, named custom waypoints, and the 100-chest vault ledger.
- **4-Tier Cave, Pit & Hazard Escape (`escape.js`)**: Immediately detects suffocation, lava, flooded caves, 1x1 pits, or being trapped underground. Recovers using: (1) saved surface breadcrumb navigation, (2) safe vertical skylight pillaring, (3) 1x3 diagonal staircase tunneling with lava avoidance and torch placement, and (4) an anti-stuck position watchdog.
- **Spiral Village Finder & 41×41 Plain Terraforming (`terraform.js`)**: Searches outward in a persistent Archimedean spiral without revisiting chunks. Scores 8 plots near the village to pick the flattest plain, then chops every tree, levels every hill block above ground height, and fills every gap, hole, or pond so the foundation is rock-solid.
- **37×37 Grand Castle Blueprint (`blueprint.js` + `builder.js`)**:
  - **Outer Curtain Walls & South Gatehouse**: Crenellated battlements, walkable rampart wall-walk, twin gatehouse guard pillars.
  - **4 Corner Watch Towers (7×7, 15 blocks tall)**: Ground arches, rampart junctions, lookout windows, crenellated crowns, beacon torches, and full internal ladder shafts.
  - **Central Keep — 100-Chest Strict Single-Item Storage Vault**: 10 columns × 5 rows × 2 stacked levels of non-merging single chests (strictly 1 item type per chest!) plus a crafting and smelting command bay.
  - **Central Keep Floor 2 — Royal Bedroom**: Grand staircase, oak plank flooring, panoramic windows, Royal Bed (auto-saved for night sleeping), and command crafting station.
- **Just-In-Time Material Gathering (`materials.js` + `storage.js`)**: While constructing the castle, the bot checks upcoming blueprint phases, pulls stored materials from the 100-chest vault first, or travels to its dedicated quarry/forest to mine stone, smelt stone bricks, chop & replant trees, craft chests/ladders/torches/tools, and return seamlessly to the exact block index.
- **Live Web HUD (`hud.js`)**: Dark monitoring dashboard showing construction percentage, active phase, live 100-chest occupancy grid, coordinates, inventory, and logs.

## Quick Start

```bash
npm install
npm start
```

Or pass arguments directly:
```bash
node bot.js cuddleneed.aternos.me 48623 MyBot 26.1
```

## Deploy on Railway
1. Extract this `.zip` and push to a private GitHub repository (do not commit `.env` or `brain.json`).
2. Configure Railway environment variables: `MC_HOST`, `MC_PORT`, `MC_USERNAME`, `MC_VERSION`, `RECONNECT_MS`, `COMBAT_RANGE`.
3. Enable a public domain in Railway Networking to view the Live HUD on `PORT`.

## In-Game Chat Commands
- `!status` — Castle completion %, current phase, vault occupancy, and cave escapes
- `!home` / `!castle` — Return to the Grand Castle
- `!village` — Walk to the discovered village
- `!goto <name>` — Travel to any saved location (`castle`, `village`, `storage`, `bedroom`, `quarry`, `farm`, `portal`, `tower1`..`tower4`, `death`, or custom waypoints)
- `!save <name>` — Save the bot's current coordinates as a named waypoint
- `!waypoints` — List all remembered coordinates
- `!store` / `!vault` — Immediately sort inventory into the 100 single-item chests
- `!escape` — Force immediate surface escape protocol
- `!come` — Walk to your position and pause
- `!pause` / `!resume` — Pause or resume autonomous operation
