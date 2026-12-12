/**
 * Grand Castle Architectural Blueprint Generator (37x37 Footprint, Height 15)
 *
 * Layout (relative to castleOrigin at groundY):
 * - Outer Curtain Walls: dx in [-18..18], dz in [-18..18], height dy=0..6 with crenellated battlements & rampart walk
 * - South Grand Gatehouse: dx in [-3..3], dz=18, twin guard turrets up to dy=9, 3-wide arched entrance
 * - 4 Corner Watch Towers (7x7 each, dy=0..14):
 *     NW (-18..-12, -18..-12), NE (12..18, -18..-12), SW (-18..-12, 12..18), SE (12..18, 12..18)
 *     Each tower has ground entry arch, rampart deck (dy=5), lookout deck (dy=10), roof battlements (dy=14), internal ladder shaft
 * - Central Keep (23x17, dx in [-11..11], dz in [-8..8]):
 *     Ground Floor (dy=0..4): Grand 100-Chest Single-Item Storage Vault
 *       - 10 symmetrical chest columns (dx = -10,-8,-6,-4,-2, +2,+4,+6,+8,+10)
 *       - 5 symmetrical chest rows (dz = -4,-2, 0,+2,+4)
 *       - 2 vertical chest levels (dy = 0 and dy = 1, open air at dy = 2 so EVERY chest opens cleanly)
 *       - Strictly zero horizontal neighbors -> NO accidental double-chest merging -> EXACTLY 100 single-item chests!
 *       - Central 3-wide promenade (dx = -1..+1), Crafting/Smelting Station at North end, Grand Staircase to Floor 2
 *     Second Floor (dy=5..10): Royal Bedroom & Command Quarters
 *       - Oak plank floor, royal bed, gear chests, windows with glass panes, bookshelves/tables, warm lighting
 *     Keep Roof (dy=11..12): Crenellated Royal Keep Terrace & Beacon Torches
 */

const CASTLE_HALF = 18; // 37x37 outer footprint (-18..18)
const PLOT_HALF = 20;   // 41x41 leveled terraforming plot (-20..20)

const CHEST_X_COLS = [-10, -8, -6, -4, -2, 2, 4, 6, 8, 10];
const CHEST_Z_ROWS = [-4, -2, 0, 2, 4];
const CHEST_Y_LEVELS = [0, 1];

const PHASES = [
  { id: 1, name: 'Keep Foundation & Courtyard Paths' },
  { id: 2, name: 'Grand Storage Vault Walls & Pillars' },
  { id: 3, name: '100 Single-Item Chests & Crafting Station' },
  { id: 4, name: 'Royal Bedroom Floor, Stairs & Quarters' },
  { id: 5, name: 'Keep Roof & Battlement Spire' },
  { id: 6, name: 'Outer Curtain Walls & South Gatehouse' },
  { id: 7, name: 'Four Corner Watch Towers & Ladders' }
];

function generateChestRegistry(origin) {
  const chests = [];
  let id = 1;
  for (let colIdx = 0; colIdx < CHEST_X_COLS.length; colIdx++) {
    const dx = CHEST_X_COLS[colIdx];
    const wing = dx < 0 ? 'West' : 'East';
    const aisle = (colIdx % 5) + 1;
    for (let rowIdx = 0; rowIdx < CHEST_Z_ROWS.length; rowIdx++) {
      const dz = CHEST_Z_ROWS[rowIdx];
      for (const dy of CHEST_Y_LEVELS) {
        chests.push({
          id: id++,
          dx,
          dy,
          dz,
          x: origin.x + dx,
          y: origin.y + dy,
          z: origin.z + dz,
          wing,
          aisle,
          bay: rowIdx + 1,
          level: dy + 1,
          placed: false,
          item: null,
          lastCount: 0,
          full: false
        });
      }
    }
  }
  return chests; // Always exactly 10 * 5 * 2 = 100 entries
}

function getWatchTowerCoords(origin) {
  return {
    NW: { x: origin.x - 15, y: origin.y + 11, z: origin.z - 15 },
    NE: { x: origin.x + 15, y: origin.y + 11, z: origin.z - 15 },
    SW: { x: origin.x - 15, y: origin.y + 11, z: origin.z + 15 },
    SE: { x: origin.x + 15, y: origin.y + 11, z: origin.z + 15 }
  };
}

function generateCastleBlueprint() {
  const blockMap = new Map();

  const setBlock = (dx, dy, dz, block, phase, zone, fallbacks = []) => {
    const key = `${dx},${dy},${dz}`;
    blockMap.set(key, { dx, dy, dz, block, phase, zone, fallbacks });
  };

  const clearBlock = (dx, dy, dz) => {
    blockMap.delete(`${dx},${dy},${dz}`);
  };

  // =========================================================================
  // PHASE 1: KEEP FOUNDATION, COURTYARD PATHS & TOWER BASES (dy = -1)
  // =========================================================================
  // Central Keep solid stone brick floor (23x17)
  for (let dx = -11; dx <= 11; dx++) {
    for (let dz = -8; dz <= 8; dz++) {
      const isAisle = dx >= -1 && dx <= 1;
      setBlock(
        dx, -1, dz,
        isAisle ? 'oak_planks' : 'stone_bricks',
        1,
        'Keep Foundation',
        isAisle ? ['*_planks', 'cobblestone'] : ['cobblestone']
      );
    }
  }

  // Grand courtyard main walkways (North-South & East-West crossways)
  for (let dz = 9; dz <= 18; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      setBlock(dx, -1, dz, 'stone_bricks', 1, 'Courtyard Path', ['cobblestone']);
    }
  }
  for (let dz = -17; dz <= -9; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      setBlock(dx, -1, dz, 'stone_bricks', 1, 'Courtyard Path', ['cobblestone']);
    }
  }
  for (let dx = -17; dx <= 17; dx++) {
    if (dx >= -11 && dx <= 11) continue;
    for (let dz = -1; dz <= 1; dz++) {
      setBlock(dx, -1, dz, 'stone_bricks', 1, 'Courtyard Path', ['cobblestone']);
    }
  }

  // =========================================================================
  // PHASE 2: CENTRAL KEEP GROUND FLOOR — 100-CHEST VAULT WALLS (dy = 0..4)
  // =========================================================================
  for (let dy = 0; dy <= 4; dy++) {
    for (let dx = -11; dx <= 11; dx++) {
      for (let dz = -8; dz <= 8; dz++) {
        const isEdgeX = Math.abs(dx) === 11;
        const isEdgeZ = Math.abs(dz) === 8;
        if (!isEdgeX && !isEdgeZ) continue;

        // Grand South Vault Entrance (dx = -1..1, dz = 8, dy = 0..2)
        if (dz === 8 && dx >= -1 && dx <= 1 && dy <= 2) continue;

        // Side Courtyard Doors (East/West center)
        if (isEdgeX && dz === 0 && dy <= 1) continue;

        // Vault Windows with glass panes at dy = 2..3
        const isWindowZ = isEdgeZ && (Math.abs(dx) === 5 || Math.abs(dx) === 8) && (dy === 2 || dy === 3);
        const isWindowX = isEdgeX && (Math.abs(dz) === 4) && (dy === 2 || dy === 3);
        if (isWindowZ || isWindowX) {
          setBlock(dx, dy, dz, 'glass_pane', 2, 'Storage Vault', ['cobblestone']);
          continue;
        }

        const isCorner = isEdgeX && isEdgeZ;
        setBlock(
          dx, dy, dz,
          isCorner ? 'stone_bricks' : (dy === 0 ? 'cobblestone' : 'stone_bricks'),
          2,
          'Storage Vault',
          ['cobblestone']
        );
      }
    }
  }

  // Entrance Doors for Keep Vault
  setBlock(0, 0, 8, 'oak_door', 2, 'Storage Vault', ['*_door']);

  // Vault ceiling lighting & central walkway torches
  for (const dz of [-5, -1, 3, 6]) {
    setBlock(-1, 3, dz, 'torch', 2, 'Storage Vault');
    setBlock(1, 3, dz, 'torch', 2, 'Storage Vault');
  }
  for (const dx of [-9, -5, 5, 9]) {
    setBlock(dx, 3, -7, 'torch', 2, 'Storage Vault');
    setBlock(dx, 3, 7, 'torch', 2, 'Storage Vault');
  }

  // =========================================================================
  // PHASE 3: 100 DEDICATED SINGLE-ITEM CHESTS + CRAFTING & SMELTING STATION
  // =========================================================================
  // 100 non-adjacent single chests (10 cols x 5 rows x 2 stacked levels)
  for (const dx of CHEST_X_COLS) {
    for (const dz of CHEST_Z_ROWS) {
      for (const dy of CHEST_Y_LEVELS) {
        setBlock(dx, dy, dz, 'chest', 3, '100-Chest Vault');
      }
    }
  }

  // Crafting & Smelting Command Bay along North Wall (dz = -7)
  setBlock(-4, 0, -7, 'crafting_table', 3, 'Crafting Station');
  setBlock(-3, 0, -7, 'crafting_table', 3, 'Crafting Station');
  setBlock(-5, 0, -7, 'furnace', 3, 'Crafting Station');
  setBlock(-6, 0, -7, 'furnace', 3, 'Crafting Station');
  setBlock(3, 0, -7, 'furnace', 3, 'Crafting Station');
  setBlock(4, 0, -7, 'furnace', 3, 'Crafting Station');
  setBlock(5, 0, -7, 'furnace', 3, 'Crafting Station');
  setBlock(6, 0, -7, 'furnace', 3, 'Crafting Station');

  // =========================================================================
  // PHASE 4: GRAND STAIRCASE & SECOND FLOOR ROYAL BEDROOM (dy = 5..10)
  // =========================================================================
  // Floor 2 deck (dy = 5) across Keep (leaving stairwell opening at dx = 0, dz = -7..-2)
  for (let dx = -11; dx <= 11; dx++) {
    for (let dz = -8; dz <= 8; dz++) {
      // Stairwell opening in North-Central promenade
      if (dx >= -1 && dx <= 1 && dz >= -7 && dz <= -2) continue;
      const isEdge = Math.abs(dx) === 11 || Math.abs(dz) === 8;
      setBlock(
        dx, 5, dz,
        isEdge ? 'stone_bricks' : 'oak_planks',
        4,
        'Royal Bedroom',
        isEdge ? ['cobblestone'] : ['*_planks', 'cobblestone']
      );
    }
  }

  // Grand Staircase climbing North -> South from dy=0..5 at dx=0 (wide 1-block walkable steps)
  // Step up: dz=-6 (dy=0), dz=-5 (dy=1), dz=-4 (dy=2), dz=-3 (dy=3), dz=-2 (dy=4) -> lands at dz=-1 (dy=5)
  for (let s = 0; s < 5; s++) {
    setBlock(0, s, -6 + s, 'oak_stairs', 4, 'Grand Staircase', ['oak_planks', '*_planks', 'cobblestone']);
    // Solid support block beneath stairs for clean pathfinding
    if (s > 0) {
      setBlock(0, s - 1, -6 + s, 'oak_planks', 4, 'Grand Staircase', ['*_planks', 'cobblestone']);
    }
  }

  // Second Floor Royal Bedroom Walls (dy = 6..10)
  for (let dy = 6; dy <= 10; dy++) {
    for (let dx = -11; dx <= 11; dx++) {
      for (let dz = -8; dz <= 8; dz++) {
        const isEdgeX = Math.abs(dx) === 11;
        const isEdgeZ = Math.abs(dz) === 8;
        if (!isEdgeX && !isEdgeZ) continue;

        // Panoramic arched bedroom windows
        const isWinZ = isEdgeZ && (Math.abs(dx) === 0 || Math.abs(dx) === 4 || Math.abs(dx) === 8) && (dy === 7 || dy === 8);
        const isWinX = isEdgeX && (Math.abs(dz) === 0 || Math.abs(dz) === 4) && (dy === 7 || dy === 8);
        if (isWinZ || isWinX) {
          setBlock(dx, dy, dz, 'glass_pane', 4, 'Royal Bedroom', ['cobblestone']);
          continue;
        }

        // Balcony door facing South courtyard
        if (dz === 8 && dx === 0 && (dy === 6 || dy === 7)) continue;

        setBlock(dx, dy, dz, 'stone_bricks', 4, 'Royal Bedroom', ['cobblestone']);
      }
    }
  }

  // Interior Royal Bedroom partition pillars & warm lighting
  for (const [px, pz] of [[-5, -3], [5, -3], [-5, 3], [5, 3]]) {
    for (let dy = 6; dy <= 10; dy++) {
      setBlock(px, dy, pz, 'oak_log', 4, 'Royal Bedroom', ['*_log', 'stone_bricks', 'cobblestone']);
    }
    setBlock(px, 8, pz + (pz < 0 ? 1 : -1), 'torch', 4, 'Royal Bedroom');
  }

  // Royal Bed Platform & Bed (East Royal Suite: dx=7, dy=6, dz=0)
  setBlock(8, 6, -1, 'oak_planks', 4, 'Royal Bedroom', ['*_planks', 'cobblestone']);
  setBlock(8, 6, 1, 'oak_planks', 4, 'Royal Bedroom', ['*_planks', 'cobblestone']);
  setBlock(8, 7, -1, 'torch', 4, 'Royal Bedroom');
  setBlock(8, 7, 1, 'torch', 4, 'Royal Bedroom');
  setBlock(7, 6, 0, 'white_bed', 4, 'Royal Bedroom', ['*_bed']);
  // Personal War-Room Gear Chests & Crafting Table in Bedroom
  setBlock(-8, 6, -5, 'crafting_table', 4, 'Royal Bedroom');
  setBlock(-8, 6, -3, 'furnace', 4, 'Royal Bedroom');
  setBlock(7, 6, 5, 'torch', 4, 'Royal Bedroom');
  setBlock(-7, 6, 5, 'torch', 4, 'Royal Bedroom');

  // =========================================================================
  // PHASE 5: KEEP ROOF & ROYAL BATTLEMENTS (dy = 11..12)
  // =========================================================================
  for (let dx = -11; dx <= 11; dx++) {
    for (let dz = -8; dz <= 8; dz++) {
      setBlock(dx, 11, dz, 'stone_bricks', 5, 'Keep Roof', ['cobblestone']);
    }
  }
  for (let dx = -11; dx <= 11; dx++) {
    for (let dz = -8; dz <= 8; dz++) {
      const isEdge = Math.abs(dx) === 11 || Math.abs(dz) === 8;
      if (!isEdge) continue;
      if ((dx + dz) % 2 === 0) {
        setBlock(dx, 12, dz, 'stone_bricks', 5, 'Keep Roof', ['cobblestone']);
      }
    }
  }
  for (const [tx, tz] of [[-11, -8], [11, -8], [-11, 8], [11, 8]]) {
    setBlock(tx, 13, tz, 'torch', 5, 'Keep Roof');
  }

  // =========================================================================
  // PHASE 6: OUTER CURTAIN WALLS (37x37) & SOUTH GRAND GATEHOUSE (dy = 0..8)
  // =========================================================================
  for (let dx = -CASTLE_HALF; dx <= CASTLE_HALF; dx++) {
    for (let dz = -CASTLE_HALF; dz <= CASTLE_HALF; dz++) {
      const absX = Math.abs(dx);
      const absZ = Math.abs(dz);
      // Skip 4 corner 7x7 Watch Tower footprints (built in Phase 7)
      if (absX >= 12 && absZ >= 12) continue;

      const isOuter = absX === CASTLE_HALF || absZ === CASTLE_HALF;
      const isRampart = (absX === CASTLE_HALF - 1 && absZ <= CASTLE_HALF - 1) ||
                        (absZ === CASTLE_HALF - 1 && absX <= CASTLE_HALF - 1);

      if (isOuter) {
        // Outer wall foundation
        setBlock(dx, -1, dz, 'cobblestone', 6, 'Outer Curtain Wall');

        for (let dy = 0; dy <= 5; dy++) {
          // South Grand Gatehouse Archway (dx = -2..2, dz = 18, dy = 0..3)
          if (dz === CASTLE_HALF && dx >= -2 && dx <= 2 && dy <= 3) {
            if (dy === 3 && Math.abs(dx) === 2) {
              setBlock(dx, dy, dz, 'stone_bricks', 6, 'South Gatehouse', ['cobblestone']);
            }
            continue;
          }
          setBlock(
            dx, dy, dz,
            dy === 0 || dy === 5 ? 'stone_bricks' : 'cobblestone',
            6,
            'Outer Curtain Wall',
            ['cobblestone']
          );
        }

        // Crenellated Battlements at dy = 6
        if ((dx + dz) % 2 === 0) {
          setBlock(dx, 6, dz, 'stone_bricks', 6, 'Outer Curtain Wall', ['cobblestone']);
        }
      }

      // Walkable Rampart Wall-Walk at dy = 4 (inner ring at +-17)
      if (isRampart) {
        setBlock(dx, 4, dz, 'stone_bricks', 6, 'Rampart Walkway', ['cobblestone']);
        if ((dx + dz) % 6 === 0) {
          setBlock(dx, 5, dz, 'torch', 6, 'Rampart Walkway');
        }
      }
    }
  }

  // South Gatehouse Flanking Guard Pillars (dx = -3 and +3, dz = 17..18, dy = 0..8)
  for (const gx of [-3, 3]) {
    for (const gz of [17, 18]) {
      for (let dy = 0; dy <= 8; dy++) {
        setBlock(gx, dy, gz, 'stone_bricks', 6, 'South Gatehouse', ['cobblestone']);
      }
    }
    setBlock(gx, 9, 18, 'torch', 6, 'South Gatehouse');
  }
  // Gatehouse bridge lintel above arch (dy = 6..7)
  for (let dx = -2; dx <= 2; dx++) {
    setBlock(dx, 6, 18, 'stone_bricks', 6, 'South Gatehouse', ['cobblestone']);
    if (dx % 2 === 0) setBlock(dx, 7, 18, 'stone_bricks', 6, 'South Gatehouse', ['cobblestone']);
  }

  // =========================================================================
  // PHASE 7: FOUR HUGE CORNER WATCH TOWERS (7x7 EACH, HEIGHT dy = 0..14)
  // =========================================================================
  const towerCenters = [
    { name: 'NW Watch Tower', cx: -15, cz: -15, doorX: 3, doorZ: 0, ladderX: -2, ladderZ: -2 },
    { name: 'NE Watch Tower', cx: 15, cz: -15, doorX: -3, doorZ: 0, ladderX: 2, ladderZ: -2 },
    { name: 'SW Watch Tower', cx: -15, cz: 15, doorX: 3, doorZ: 0, ladderX: -2, ladderZ: 2 },
    { name: 'SE Watch Tower', cx: 15, cz: 15, doorX: -3, doorZ: 0, ladderX: 2, ladderZ: 2 }
  ];

  for (const t of towerCenters) {
    // Foundation & Ground Floor (dy = -1)
    for (let lx = -3; lx <= 3; lx++) {
      for (let lz = -3; lz <= 3; lz++) {
        setBlock(t.cx + lx, -1, t.cz + lz, 'cobblestone', 7, t.name);
      }
    }

    // Tower Walls (dy = 0..13)
    for (let dy = 0; dy <= 13; dy++) {
      for (let lx = -3; lx <= 3; lx++) {
        for (let lz = -3; lz <= 3; lz++) {
          const isEdge = Math.abs(lx) === 3 || Math.abs(lz) === 3;
          const isCorner = Math.abs(lx) === 3 && Math.abs(lz) === 3;
          if (!isEdge) continue;

          // Courtyard Ground Entrance (dy = 0..2)
          if (lx === t.doorX && lz === t.doorZ && dy <= 2) continue;

          // Rampart Walk Connection Doorway (dy = 5..6) on inward faces
          const isRampartDoorX = (t.cx < 0 ? lx === 3 : lx === -3) && lz === 0 && (dy === 5 || dy === 6);
          const isRampartDoorZ = (t.cz < 0 ? lz === 3 : lz === -3) && lx === 0 && (dy === 5 || dy === 6);
          if (isRampartDoorX || isRampartDoorZ) continue;

          // Watch Tower Lookout Arrow Slits & Observation Windows (dy = 7..8 and dy = 11..12)
          const isLookoutWindow =
            ((Math.abs(lx) === 3 && Math.abs(lz) <= 1) || (Math.abs(lz) === 3 && Math.abs(lx) <= 1)) &&
            (dy === 11 || dy === 12);
          const isArrowSlit =
            ((Math.abs(lx) === 3 && lz === 0) || (Math.abs(lz) === 3 && lx === 0)) &&
            (dy === 2 || dy === 8);
          if (isLookoutWindow || isArrowSlit) continue;

          setBlock(
            t.cx + lx, dy, t.cz + lz,
            isCorner || dy === 0 || dy === 5 || dy === 10 || dy === 13 ? 'stone_bricks' : 'cobblestone',
            7,
            t.name,
            ['cobblestone']
          );
        }
      }
    }

    // Intermediate Floors inside Watch Tower: dy = 4 (rampart level) & dy = 10 (lookout deck)
    for (const floorY of [4, 10]) {
      for (let lx = -2; lx <= 2; lx++) {
        for (let lz = -2; lz <= 2; lz++) {
          // Leave ladder shaft open
          if (lx === t.ladderX && lz === t.ladderZ) continue;
          setBlock(t.cx + lx, floorY, t.cz + lz, 'oak_planks', 7, t.name, ['*_planks', 'cobblestone']);
        }
      }
    }

    // Watch Tower Roof Deck (dy = 13) & Crenellated Crown (dy = 14)
    for (let lx = -3; lx <= 3; lx++) {
      for (let lz = -3; lz <= 3; lz++) {
        const isEdge = Math.abs(lx) === 3 || Math.abs(lz) === 3;
        if (!isEdge) {
          if (lx === t.ladderX && lz === t.ladderZ) continue;
          setBlock(t.cx + lx, 13, t.cz + lz, 'stone_bricks', 7, t.name, ['cobblestone']);
        } else if ((lx + lz) % 2 === 0) {
          setBlock(t.cx + lx, 14, t.cz + lz, 'stone_bricks', 7, t.name, ['cobblestone']);
        }
      }
    }

    // Corner Beacon Torches on top of every Watch Tower
    for (const [bx, bz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) {
      setBlock(t.cx + bx, 15, t.cz + bz, 'torch', 7, t.name);
    }

    // Internal Ladders climbing from ground (dy=0) to lookout deck & roof (dy=13)
    for (let dy = 0; dy <= 13; dy++) {
      setBlock(t.cx + t.ladderX, dy, t.cz + t.ladderZ, 'ladder', 7, t.name);
    }
    // Lookout deck interior torches
    setBlock(t.cx, 11, t.cz, 'torch', 7, t.name);
  }

  // Sort strictly by: Phase -> Y bottom-up -> radial sweep so bot always builds bottom-up safely
  const blocks = [...blockMap.values()].sort((a, b) => {
    if (a.phase !== b.phase) return a.phase - b.phase;
    if (a.dy !== b.dy) return a.dy - b.dy;
    if (a.dz !== b.dz) return a.dz - b.dz;
    return a.dx - b.dx;
  });

  // Compute Bill of Materials
  const materials = {};
  for (const b of blocks) {
    materials[b.block] = (materials[b.block] || 0) + 1;
  }

  return {
    blocks,
    materials,
    totalBlocks: blocks.length,
    phases: PHASES,
    castleHalf: CASTLE_HALF,
    plotHalf: PLOT_HALF
  };
}

module.exports = {
  CASTLE_HALF,
  PLOT_HALF,
  PHASES,
  CHEST_X_COLS,
  CHEST_Z_ROWS,
  CHEST_Y_LEVELS,
  generateChestRegistry,
  getWatchTowerCoords,
  generateCastleBlueprint
};
