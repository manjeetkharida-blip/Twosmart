const { Vec3 } = require('vec3');
const { goals: { GoalNear, GoalXZ } } = require('mineflayer-pathfinder');
const { saveBrain, toVec3, fromVec3, setWaypoint } = require('./brain');
const { CASTLE_HALF, PLOT_HALF, generateChestRegistry, getWatchTowerCoords } = require('./blueprint');
const { AXES, PICKAXES, SHOVELS, ensureBasicTools, gatherFiller } = require('./materials');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VILLAGE_BLOCKS = new Set([
  'bell', 'hay_block', 'composter', 'lectern', 'blast_furnace',
  'smoker', 'cartography_table', 'fletching_table', 'grindstone',
  'loom', 'smithing_table', 'stonecutter', 'dirt_path'
]);

const FOLIAGE_REMOVE = new Set([
  'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern', 'dead_bush',
  'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy',
  'cornflower', 'lily_of_the_valley', 'sunflower', 'lilac', 'rose_bush', 'peony',
  'brown_mushroom', 'red_mushroom', 'sugar_cane', 'bamboo', 'cactus', 'vine',
  'snow', 'sweet_berry_bush', 'pink_petals'
]);

const LIQUIDS = new Set(['water', 'flowing_water', 'lava', 'flowing_lava']);

function isTreeBlock(b) {
  if (!b) return false;
  return b.name.endsWith('_log') || b.name.endsWith('_leaves') || b.name.endsWith('_wood') || b.name === 'vine';
}

function getSurfaceY(bot, x, z, refY = 70) {
  const maxY = Math.min(200, refY + 24);
  const minY = Math.max(40, refY - 24);
  for (let y = maxY; y >= minY; y--) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b) continue;
    if (b.name === 'air' || b.name === 'cave_air' || isTreeBlock(b) || FOLIAGE_REMOVE.has(b.name)) continue;
    if (b.boundingBox === 'block' || LIQUIDS.has(b.name)) return y;
  }
  return refY;
}

// Next waypoint on an expanding Archimedean square spiral (64-block step spacing)
function nextSpiralTarget(brain, origin) {
  const s = brain.spiral;
  const stepSize = 64;
  s.x += s.dx;
  s.z += s.dz;
  s.segmentPassed++;
  s.step++;
  if (s.segmentPassed === s.segmentLength) {
    s.segmentPassed = 0;
    const tmp = s.dx;
    s.dx = -s.dz;
    s.dz = tmp;
    if (s.dz === 0) s.segmentLength++;
  }
  saveBrain(brain);
  return new Vec3(origin.x + s.x * stepSize, origin.y, origin.z + s.z * stepSize);
}

/**
 * 1. Intelligent Spiral Village Finder
 * Searches outward systematically in a spiral without revisiting chunks,
 * logging every village and exposed ore vein discovered.
 */
async function findVillage(bot, ctx) {
  if (ctx.brain.village) return true;
  ctx.setStage('Searching for village (spiral scan)');

  // Check for villagers or iron golems first
  const villager = bot.nearestEntity((e) =>
    e && e.position && ['villager', 'iron_golem'].includes((e.name || '').toLowerCase())
  );
  if (villager) {
    const pos = fromVec3(villager.position);
    ctx.brain.village = pos;
    ctx.brain.discoveredVillages.push({ ...pos, foundAt: Date.now() });
    setWaypoint(ctx.brain, 'village', pos, 'overworld', 'Primary discovered village');
    ctx.addLog(`🏘 Found village via ${villager.name} at (${pos.x}, ${pos.y}, ${pos.z})`);
    return true;
  }

  // Check for village structure blocks
  const vBlock = bot.findBlock({
    matching: (b) => b && VILLAGE_BLOCKS.has(b.name),
    maxDistance: 72
  });
  if (vBlock) {
    const pos = fromVec3(vBlock.position);
    ctx.brain.village = pos;
    ctx.brain.discoveredVillages.push({ ...pos, foundAt: Date.now() });
    setWaypoint(ctx.brain, 'village', pos, 'overworld', `Village (${vBlock.name})`);
    ctx.addLog(`🏘 Found village (${vBlock.name}) at (${pos.x}, ${pos.y}, ${pos.z})`);
    return true;
  }

  // Advance along persistent expanding spiral from spawn
  const origin = ctx.brain.spawn ? toVec3(ctx.brain.spawn) : bot.entity.position.floored();
  const target = nextSpiralTarget(ctx.brain, origin);
  ctx.addLog(`🧭 Spiral search step #${ctx.brain.spiral.step} -> (${target.x}, ${target.z})`);
  await ctx.gotoSafe(new GoalXZ(target.x, target.z), true, 16000);
  return false;
}

/**
 * 2. Huge Plain Plot Evaluator & Selector
 * Scans 8 candidate zones around the village (distance 44 blocks) to pick
 * the flattest, driest, cleanest 41x41 plain site for the 37x37 Grand Castle.
 */
async function selectHugePlainPlot(bot, ctx) {
  if (ctx.brain.castleOrigin && ctx.brain.castleBounds) return true;
  if (!ctx.brain.village) return false;

  ctx.setStage('Scanning for huge plain castle plot');
  const v = toVec3(ctx.brain.village);
  const offsets = [
    [46, 0], [-46, 0], [0, 46], [0, -46],
    [38, 38], [-38, 38], [38, -38], [-38, -38]
  ];

  let bestSite = null;
  let bestScore = -Infinity;

  for (const [ox, oz] of offsets) {
    if (!ctx.isRunning() || ctx.isPaused()) return false;
    const cx = v.x + ox;
    const cz = v.z + oz;
    await ctx.gotoSafe(new GoalXZ(cx, cz), true, 14000);

    const refY = Math.floor(bot.entity.position.y);
    const heights = [];
    let waterPenalty = 0;
    let treePenalty = 0;
    let grassBonus = 0;

    // Sample a grid across the 41x41 candidate plot
    for (let dx = -PLOT_HALF; dx <= PLOT_HALF; dx += 4) {
      for (let dz = -PLOT_HALF; dz <= PLOT_HALF; dz += 4) {
        const sy = getSurfaceY(bot, cx + dx, cz + dz, refY);
        heights.push(sy);
        const top = bot.blockAt(new Vec3(cx + dx, sy, cz + dz));
        if (top && LIQUIDS.has(top.name)) waterPenalty += 12;
        if (top && (top.name === 'grass_block' || top.name === 'dirt')) grassBonus += 3;
        const above = bot.blockAt(new Vec3(cx + dx, sy + 2, cz + dz));
        if (above && isTreeBlock(above)) treePenalty += 2;
      }
    }

    heights.sort((a, b) => a - b);
    const medianY = heights[Math.floor(heights.length / 2)] || refY;
    const variance = heights.reduce((acc, h) => acc + Math.abs(h - medianY), 0) / Math.max(1, heights.length);
    const score = grassBonus - variance * 8 - waterPenalty - treePenalty;

    ctx.addLog(`📐 Plot (${cx}, ${medianY}, ${cz}) score=${score.toFixed(1)} var=${variance.toFixed(1)}`);
    if (score > bestScore) {
      bestScore = score;
      bestSite = { x: cx, y: medianY + 1, z: cz }; // groundY is walkable surface (floor sits at groundY - 1)
    }
    // Early accept if we found a gorgeous flat plain
    if (variance < 1.8 && waterPenalty === 0) break;
  }

  if (!bestSite) {
    bestSite = {
      x: v.x + 44,
      y: Math.floor(bot.entity.position.y),
      z: v.z + 12
    };
  }

  ctx.brain.castleOrigin = bestSite;
  ctx.brain.castleBounds = {
    minX: bestSite.x - PLOT_HALF,
    maxX: bestSite.x + PLOT_HALF,
    minZ: bestSite.z - PLOT_HALF,
    maxZ: bestSite.z + PLOT_HALF,
    groundY: bestSite.y
  };
  ctx.brain.storageOrigin = { x: bestSite.x, y: bestSite.y, z: bestSite.z };
  ctx.brain.watchTowers = getWatchTowerCoords(bestSite);

  // Initialize exact 100-chest vault coordinate registry
  if (!ctx.brain.chests || ctx.brain.chests.length !== 100) {
    ctx.brain.chests = generateChestRegistry(bestSite);
  }

  setWaypoint(ctx.brain, 'castle', bestSite, 'overworld', '37x37 Grand Castle center');
  setWaypoint(ctx.brain, 'storage', ctx.brain.storageOrigin, 'overworld', '100-Chest Vault');
  saveBrain(ctx.brain, true);
  ctx.addLog(`🏰 Locked huge plain castle plot at (${bestSite.x}, ${bestSite.y}, ${bestSite.z}) [41x41 site]`);
  return true;
}

/**
 * 3. Full 3-Phase Terraforming of the 41x41 Plain Plot
 *  - Step A: Chop every tree, leaf, and foliage block on the plot (collecting wood!)
 *  - Step B: Remove all hills/blocks above groundY (collecting dirt & stone!)
 *  - Step C: Fill all gaps, holes, ravines, and water ponds at groundY - 1
 */
async function terraformCastlePlot(bot, ctx) {
  if (ctx.brain.terraform.done) return true;
  if (!ctx.brain.castleOrigin) {
    const picked = await selectHugePlainPlot(bot, ctx);
    if (!picked) return false;
  }

  const origin = toVec3(ctx.brain.castleOrigin);
  const groundY = origin.y;
  ctx.brain.terraform.started = true;

  // Ensure working axe, pickaxe, and shovel
  await ensureBasicTools(bot, ctx, true, true, true);

  // Walk onto the plot if far away
  if (bot.entity.position.distanceTo(origin) > PLOT_HALF + 8) {
    await ctx.gotoSafe(new GoalNear(origin.x, groundY, origin.z, 5), true, 16000);
  }

  // -------------------------------------------------------------------------
  // STEP A: Clear all trees (logs, leaves, vines) across the 41x41 plot
  // -------------------------------------------------------------------------
  if (!ctx.brain.terraform.treesCleared) {
    ctx.setStage('Terraforming: Breaking trees on plot');
    let clearedThisBatch = 0;

    for (let attempt = 0; attempt < 24; attempt++) {
      if (!ctx.isRunning() || ctx.isPaused()) return false;
      const treePos = bot.findBlocks({
        matching: (b) => b && isTreeBlock(b),
        maxDistance: PLOT_HALF * 2 + 6,
        count: 80
      }).find((p) =>
        !ctx.isFailedBlock(p) &&
        Math.abs(p.x - origin.x) <= PLOT_HALF &&
        Math.abs(p.z - origin.z) <= PLOT_HALF &&
        p.y >= groundY - 1 &&
        p.y <= groundY + 22
      );

      if (!treePos) {
        ctx.brain.terraform.treesCleared = true;
        saveBrain(ctx.brain, true);
        ctx.addLog('🪓 All trees cleared from the 41x41 castle plot!');
        break;
      }

      const ok = await ctx.mineBlockAt(treePos, 'plot tree', AXES, true, false);
      if (ok) {
        clearedThisBatch++;
        ctx.brain.stats.blocksMined++;
      } else break;
    }

    if (!ctx.brain.terraform.treesCleared && clearedThisBatch > 0) return false;
  }

  // -------------------------------------------------------------------------
  // STEP B: Level hills & remove all blocks above groundY across 41x41 plot
  // -------------------------------------------------------------------------
  if (!ctx.brain.terraform.leveled) {
    ctx.setStage('Terraforming: Removing blocks & leveling plain');
    let removedThisBatch = 0;

    for (let attempt = 0; attempt < 28; attempt++) {
      if (!ctx.isRunning() || ctx.isPaused()) return false;
      const highCandidates = bot.findBlocks({
        matching: (b) => b && (b.boundingBox === 'block' || FOLIAGE_REMOVE.has(b.name)) && b.name !== 'bedrock',
        maxDistance: PLOT_HALF * 2 + 6,
        count: 140
      }).filter((p) =>
        !ctx.isFailedBlock(p) &&
        Math.abs(p.x - origin.x) <= PLOT_HALF &&
        Math.abs(p.z - origin.z) <= PLOT_HALF &&
        p.y >= groundY &&
        p.y <= groundY + 14
      );

      // Clear from highest Y downward so hills shave off smoothly
      highCandidates.sort((a, b) => b.y - a.y);
      const bPos = highCandidates[0];

      if (!bPos) {
        ctx.brain.terraform.leveled = true;
        saveBrain(ctx.brain, true);
        ctx.addLog('⛏ Plot hills & obstructions completely leveled!');
        break;
      }

      const highBlock = bot.blockAt(bPos);
      const isEarth = highBlock && ['dirt', 'grass_block', 'sand', 'gravel', 'clay', 'podzol', 'coarse_dirt'].includes(highBlock.name);
      const tools = isEarth ? SHOVELS : (isTreeBlock(highBlock) ? AXES : PICKAXES);
      const ok = await ctx.mineBlockAt(bPos, 'leveling block', tools, true, false);
      if (ok) {
        removedThisBatch++;
        ctx.brain.stats.blocksMined++;
      } else break;
    }

    if (!ctx.brain.terraform.leveled && removedThisBatch > 0) return false;
  }

  // -------------------------------------------------------------------------
  // STEP C: Fill all gaps, dips, caves & water ponds at groundY - 1
  // -------------------------------------------------------------------------
  if (!ctx.brain.terraform.gapsFilled) {
    ctx.setStage('Terraforming: Filling gaps & ponds');
    const totalCols = (PLOT_HALF * 2 + 1) * (PLOT_HALF * 2 + 1);
    const width = PLOT_HALF * 2 + 1;
    let filledThisBatch = 0;

    while (ctx.brain.terraform.colCursor < totalCols && filledThisBatch < 24) {
      if (!ctx.isRunning() || ctx.isPaused()) return false;
      const idx = ctx.brain.terraform.colCursor;
      const dx = (idx % width) - PLOT_HALF;
      const dz = Math.floor(idx / width) - PLOT_HALF;
      const targetPos = new Vec3(origin.x + dx, groundY - 1, origin.z + dz);

      // Ensure chunk around column is loaded by moving closer if far
      if (bot.entity.position.distanceTo(targetPos) > 26) {
        await ctx.gotoSafe(new GoalNear(targetPos.x, groundY, targetPos.z, 12), true, 10000);
      }

      const existing = bot.blockAt(targetPos);
      if (existing && existing.boundingBox === 'block' && !LIQUIDS.has(existing.name)) {
        ctx.brain.terraform.colCursor++;
        continue;
      }

      // Need filler block to plug this gap/water/hole!
      if (ctx.countItem('dirt') + ctx.countItem('cobblestone') < 4) {
        await gatherFiller(bot, ctx, 48);
        return false;
      }

      // Find nearest solid support underneath (up to 4 blocks down) and build up to groundY - 1
      let baseY = groundY - 2;
      while (baseY >= groundY - 5) {
        const below = bot.blockAt(new Vec3(targetPos.x, baseY, targetPos.z));
        if (below && below.boundingBox === 'block') break;
        baseY--;
      }

      for (let py = Math.max(baseY + 1, groundY - 4); py <= groundY - 1; py++) {
        const fillPos = new Vec3(targetPos.x, py, targetPos.z);
        const cur = bot.blockAt(fillPos);
        if (cur && cur.boundingBox === 'block') continue;

        await ctx.gotoSafe(new GoalNear(fillPos.x, groundY, fillPos.z, 3), true, 6000);
        const filler = bot.inventory.items().find((i) =>
          ['dirt', 'cobblestone', 'cobbled_deepslate', 'andesite', 'diorite', 'granite'].includes(i.name)
        );
        if (!filler) break;

        const dirs = [
          new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
          new Vec3(0, 0, 1), new Vec3(0, 0, -1)
        ];
        for (const d of dirs) {
          const ref = bot.blockAt(fillPos.plus(d));
          if (ref && ref.boundingBox === 'block') {
            try {
              await bot.equip(filler, 'hand');
              await bot.placeBlock(ref, d.scaled(-1));
              await sleep(90);
              filledThisBatch++;
              ctx.brain.stats.blocksPlaced++;
              break;
            } catch (_) {}
          }
        }
      }

      ctx.brain.terraform.colCursor++;
      if (ctx.brain.terraform.colCursor % 25 === 0) saveBrain(ctx.brain);
    }

    if (ctx.brain.terraform.colCursor >= totalCols) {
      ctx.brain.terraform.gapsFilled = true;
      ctx.brain.terraform.done = true;
      saveBrain(ctx.brain, true);
      ctx.addLog('✅ Huge 41x41 plain plot fully cleared, leveled, and gap-filled! Ready for Castle!');
      return true;
    }
    return false;
  }

  return true;
}

module.exports = {
  VILLAGE_BLOCKS,
  findVillage,
  selectHugePlainPlot,
  terraformCastlePlot
};
