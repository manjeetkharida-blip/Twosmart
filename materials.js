const { Vec3 } = require('vec3');
const { goals: { GoalNear, GoalXZ } } = require('mineflayer-pathfinder');
const { saveBrain, toVec3, fromVec3, isInsideCastleFootprint, isInsideVillage } = require('./brain');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PICKAXES = ['netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'];
const AXES = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe'];
const SHOVELS = ['netherite_shovel', 'diamond_shovel', 'iron_shovel', 'stone_shovel', 'wooden_shovel'];

function countMatching(bot, itemName) {
  if (itemName.startsWith('*')) {
    const suf = itemName.slice(1);
    return bot.inventory.items().filter((i) => i.name.endsWith(suf)).reduce((s, i) => s + i.count, 0);
  }
  return bot.inventory.items().filter((i) => i.name === itemName).reduce((s, i) => s + i.count, 0);
}

// Pick a dedicated quarry site 32 blocks outside the castle & away from the village
function ensureQuarryLocation(bot, ctx) {
  if (ctx.brain.quarry && ctx.brain.castleOrigin) return toVec3(ctx.brain.quarry);
  // Before the castle site is selected, mine stone near the bot's current position without locking brain.quarry
  if (!ctx.brain.castleOrigin) {
    return bot.entity.position.floored();
  }
  const origin = toVec3(ctx.brain.castleOrigin);
  const candidates = [
    origin.offset(-32, 0, 0),
    origin.offset(32, 0, 0),
    origin.offset(0, 0, -32),
    origin.offset(0, 0, 32)
  ];
  const chosen = candidates.find((c) => !isInsideVillage(ctx.brain, c, 28)) || candidates[0];
  ctx.brain.quarry = fromVec3(chosen);
  saveBrain(ctx.brain, true);
  ctx.addLog(`⛏ Registered dedicated quarry at (${chosen.x}, ${chosen.y}, ${chosen.z})`);
  return chosen;
}

// Ensure the bot has working tools before mining/chopping
async function ensureBasicTools(bot, ctx, needPick = true, needAxe = false, needShovel = false) {
  const hasPick = ctx.hasAny(PICKAXES);
  const hasAxe = ctx.hasAny(AXES);
  const hasShovel = ctx.hasAny(SHOVELS);

  if ((!needPick || hasPick) && (!needAxe || hasAxe) && (!needShovel || hasShovel)) return true;

  // Gather logs bare-handed (skipToolCheck = true) to prevent mutual recursion with gatherLogs
  if (ctx.countSuffix('_planks') < 12 && ctx.countSuffix('_log') < 4) {
    await gatherLogs(bot, ctx, 6, true);
  }
  if (ctx.countSuffix('_planks') < 4 && ctx.countSuffix('_log') < 1) {
    return false;
  }

  await ctx.craftPlanks(12);
  const table = await ctx.ensureTableAndSticks(6);
  if (!table) return false;

  const hasIron = ctx.countItem('iron_ingot') >= 3;
  const hasCobble = ctx.countItem('cobblestone') >= 3;

  if (needPick && !hasPick) {
    if (hasIron) await ctx.craftItem('iron_pickaxe', 1, table);
    else if (hasCobble) await ctx.craftItem('stone_pickaxe', 1, table);
    else { await ctx.craftPlanks(3); await ctx.craftItem('wooden_pickaxe', 1, table); }
  }
  if (needAxe && !hasAxe) {
    if (ctx.countItem('iron_ingot') >= 3) await ctx.craftItem('iron_axe', 1, table);
    else if (ctx.countItem('cobblestone') >= 3) await ctx.craftItem('stone_axe', 1, table);
    else { await ctx.craftPlanks(3); await ctx.craftItem('wooden_axe', 1, table); }
  }
  if (needShovel && !hasShovel) {
    if (ctx.countItem('iron_ingot') >= 1) await ctx.craftItem('iron_shovel', 1, table);
    else if (ctx.countItem('cobblestone') >= 1) await ctx.craftItem('stone_shovel', 1, table);
    else { await ctx.craftPlanks(2); await ctx.craftItem('wooden_shovel', 1, table); }
  }
  return true;
}

// Chop trees OUTSIDE the castle & village and replant saplings
async function gatherLogs(bot, ctx, targetLogs = 16, skipToolCheck = false) {
  ctx.setStage(`Gathering wood (${ctx.countSuffix('_log')}/${targetLogs} logs)`);

  // Only craft an axe if we aren't already inside ensureBasicTools AND already have wood/planks
  if (!skipToolCheck && !ctx.hasAny(AXES) && (ctx.countSuffix('_planks') >= 8 || ctx.countSuffix('_log') >= 3)) {
    await ensureBasicTools(bot, ctx, false, true, false);
  }

  if (ctx.brain.castleOrigin && ctx.brain.forest && bot.entity.position.distanceTo(toVec3(ctx.brain.forest)) > 35) {
    const f = toVec3(ctx.brain.forest);
    await ctx.gotoSafe(new GoalXZ(f.x, f.z), true, 14000);
  }

  let attempts = 0;
  while (ctx.isRunning() && !ctx.isPaused() && ctx.countSuffix('_log') < targetLogs && attempts < 18) {
    attempts++;
    const logPos = bot.findBlock({
      matching: (b) => b && b.name.endsWith('_log') &&
        !isInsideCastleFootprint(ctx.brain, b.position, 2) &&
        !isInsideVillage(ctx.brain, b.position, 22),
      maxDistance: 56
    });

    if (!logPos) {
      await ctx.wander(42);
      continue;
    }

    // Remember this forest spot near the castle for future trips
    if (ctx.brain.castleOrigin && !ctx.brain.forest) {
      ctx.brain.forest = fromVec3(logPos.position);
      saveBrain(ctx.brain);
    }

    const basePos = logPos.position.clone();
    const ok = await ctx.mineBlock((b) => b && b.position.equals(basePos), 'logs', AXES, true, 56, false);
    if (ok) {
      ctx.brain.stats.treesChopped++;
      // Chop stacked logs directly above to harvest the whole tree
      for (let dy = 1; dy <= 5; dy++) {
        const up = bot.blockAt(basePos.offset(0, dy, 0));
        if (up && up.name.endsWith('_log')) {
          await ctx.mineBlock((b) => b && b.position.equals(up.position), 'tree trunk', AXES, true, 10, false);
        } else break;
      }
      // Replant sapling if carrying one
      const sapling = bot.inventory.items().find((i) => i.name.endsWith('_sapling'));
      const soil = bot.blockAt(basePos.offset(0, -1, 0));
      const spot = bot.blockAt(basePos);
      if (sapling && soil && (soil.name === 'dirt' || soil.name === 'grass_block') && spot && spot.name === 'air') {
        try {
          await bot.equip(sapling, 'hand');
          await bot.placeBlock(soil, new Vec3(0, 1, 0));
        } catch (_) {}
      }
    }
  }
  return ctx.countSuffix('_log') >= Math.min(4, targetLogs);
}

// Mine cobblestone / stone / coal / iron cleanly at the dedicated quarry
async function gatherStoneAtQuarry(bot, ctx, targetCobble = 48) {
  ctx.setStage(`Quarrying stone (${ctx.countItem('cobblestone')}/${targetCobble})`);
  await ensureBasicTools(bot, ctx, true, false, false);
  if (!ctx.hasAny(PICKAXES)) return false;

  const quarry = ensureQuarryLocation(bot, ctx);
  if (bot.entity.position.distanceTo(quarry) > 16) {
    await ctx.gotoSafe(new GoalXZ(quarry.x, quarry.z), true, 16000);
  }

  let mined = 0;
  let attempts = 0;
  while (ctx.isRunning() && !ctx.isPaused() && ctx.countItem('cobblestone') < targetCobble && attempts < 28) {
    attempts++;
    if (!ctx.hasAny(PICKAXES)) {
      await ensureBasicTools(bot, ctx, true, false, false);
      if (!ctx.hasAny(PICKAXES)) break;
    }

    // Opportunistically grab exposed coal or iron ore right in the quarry
    const stonePos = bot.findBlock({
      matching: (b) => b &&
        (b.name === 'stone' || b.name === 'cobblestone' || b.name === 'coal_ore' || b.name === 'iron_ore') &&
        b.position.y >= 40 &&
        !isInsideCastleFootprint(ctx.brain, b.position, 4) &&
        !isInsideVillage(ctx.brain, b.position, 24),
      maxDistance: 28
    });

    if (stonePos) {
      const ok = await ctx.mineBlock((b) => b && b.position.equals(stonePos.position), 'quarry stone', PICKAXES, true, 30, true);
      if (ok) {
        mined++;
        ctx.brain.stats.blocksMined++;
      }
    } else {
      // Dig down gently 3 blocks at quarry to expose stone layer under grass/dirt
      const p = bot.entity.position.floored();
      const under = bot.blockAt(p.offset(1, -1, 0));
      if (under && (under.name === 'grass_block' || under.name === 'dirt')) {
        await ctx.mineBlock((b) => b && b.position.equals(under.position), 'topsoil', SHOVELS, true, 6, false);
      } else {
        await ctx.wander(18);
      }
    }
  }
  saveBrain(ctx.brain);
  return mined > 0 || ctx.countItem('cobblestone') >= targetCobble;
}

// Gather dirt/cobblestone filler for terraforming gaps
async function gatherFiller(bot, ctx, targetCount = 32) {
  const cur = ctx.countItem('dirt') + ctx.countItem('cobblestone');
  if (cur >= targetCount) return true;
  ctx.setStage(`Gathering gap filler (${cur}/${targetCount})`);
  await ensureBasicTools(bot, ctx, true, false, true);

  const quarry = ensureQuarryLocation(bot, ctx);
  await ctx.gotoSafe(new GoalXZ(quarry.x, quarry.z), true, 14000);

  for (let i = 0; i < 20; i++) {
    if (!ctx.isRunning() || ctx.isPaused()) break;
    if (ctx.countItem('dirt') + ctx.countItem('cobblestone') >= targetCount) break;
    const dirt = bot.findBlock({
      matching: (b) => b && (b.name === 'dirt' || b.name === 'grass_block' || b.name === 'stone') &&
        !isInsideCastleFootprint(ctx.brain, b.position, 4) &&
        !isInsideVillage(ctx.brain, b.position, 24),
      maxDistance: 24
    });
    if (!dirt) break;
    const tools = dirt.name === 'stone' ? PICKAXES : SHOVELS;
    await ctx.mineBlock((b) => b && b.position.equals(dirt.position), 'filler', tools, true, 24, false);
  }
  return ctx.countItem('dirt') + ctx.countItem('cobblestone') > 0;
}

// Gather coal or smelt charcoal for torches & smelting
async function gatherFuel(bot, ctx, targetFuel = 8) {
  const cur = ctx.countItem('coal') + ctx.countItem('charcoal');
  if (cur >= targetFuel) return true;

  ctx.setStage('Gathering coal / charcoal');
  await ensureBasicTools(bot, ctx, true, false, false);

  for (let i = 0; i < 8; i++) {
    if (ctx.countItem('coal') + ctx.countItem('charcoal') >= targetFuel) return true;
    const coal = await ctx.mineBlock(
      (b) => b && (b.name === 'coal_ore' || b.name === 'deepslate_coal_ore'),
      'coal ore',
      PICKAXES,
      true,
      44,
      true
    );
    if (!coal) break;
  }

  // Fallback: smelt logs into charcoal if no coal ore nearby
  if (ctx.countItem('coal') + ctx.countItem('charcoal') < targetFuel) {
    if (ctx.countSuffix('_log') < 4) await gatherLogs(bot, ctx, 6);
    const anyLog = bot.inventory.items().find((i) => i.name.endsWith('_log'));
    if (anyLog) {
      await ctx.smeltItems(anyLog.name, Math.min(6, anyLog.count));
    }
  }
  return ctx.countItem('coal') + ctx.countItem('charcoal') > 0;
}

/**
 * Just-In-Time Material Fulfillment Engine
 * Called directly by the Castle Builder whenever a material runs short mid-build.
 * 1) Checks the 100-Chest Storage Vault first!
 * 2) Mines / chops / smelts / crafts the exact needed material autonomously.
 */
async function acquireMaterial(bot, ctx, itemName, neededQty, storageModule = null) {
  const current = countMatching(bot, itemName);
  if (current >= neededQty) return true;
  const deficit = neededQty - current;

  // Step 1: Try withdrawing from our 100-Chest Storage Vault first!
  if (storageModule && ctx.brain.chests.some((c) => c.placed && c.item === itemName && c.lastCount > 0)) {
    const withdrew = await storageModule.withdrawItem(bot, ctx, itemName, deficit);
    if (withdrew && countMatching(bot, itemName) >= neededQty) return true;
  }

  ctx.addLog(`📦 Gathering construction material: ${itemName} (need ${neededQty})`);

  // Cobblestone
  if (itemName === 'cobblestone') {
    return gatherStoneAtQuarry(bot, ctx, Math.min(96, neededQty + 24));
  }

  // Stone Bricks: smelt cobble -> stone -> craft stone_bricks (or gather cobble fallback)
  if (itemName === 'stone_bricks') {
    const bricksNeeded = Math.min(64, Math.ceil((neededQty - countMatching(bot, 'stone_bricks')) / 4) * 4);
    if (ctx.countItem('stone') < bricksNeeded) {
      if (ctx.countItem('cobblestone') < bricksNeeded) {
        await gatherStoneAtQuarry(bot, ctx, bricksNeeded + 16);
      }
      if (ctx.countItem('coal') + ctx.countItem('charcoal') < 4) {
        await gatherFuel(bot, ctx, 6);
      }
      if (ctx.countItem('furnace') === 0 && !bot.findBlock({ matching: (b) => b.name === 'furnace', maxDistance: 24 })) {
        const table = await ctx.ensureTableAndSticks(0);
        if (table && ctx.countItem('cobblestone') >= 8) await ctx.craftItem('furnace', 1, table);
      }
      await ctx.smeltItems('cobblestone', Math.min(32, bricksNeeded));
    }
    if (ctx.countItem('stone') >= 4) {
      const table = await ctx.ensureTableAndSticks(0);
      if (table) {
        const batches = Math.floor(ctx.countItem('stone') / 4);
        await ctx.craftItem('stone_bricks', batches, table);
      }
    }
    return ctx.countItem('stone_bricks') > 0 || ctx.countItem('cobblestone') >= neededQty;
  }

  // Logs
  if (itemName === 'oak_log' || itemName === '*_log') {
    return gatherLogs(bot, ctx, Math.min(32, neededQty + 4));
  }

  // Planks
  if (itemName === 'oak_planks' || itemName === '*_planks') {
    const logsNeeded = Math.ceil(deficit / 4) + 2;
    if (ctx.countSuffix('_log') < logsNeeded) {
      await gatherLogs(bot, ctx, Math.min(32, logsNeeded + 4));
    }
    return ctx.craftPlanks(neededQty);
  }

  // Chests (100 single-item vault chests! 1 chest = 8 planks = 2 logs)
  if (itemName === 'chest') {
    const batch = Math.min(16, deficit);
    const planksNeeded = batch * 8;
    if (ctx.countSuffix('_planks') < planksNeeded) {
      const logsNeeded = Math.ceil((planksNeeded - ctx.countSuffix('_planks')) / 4);
      if (ctx.countSuffix('_log') < logsNeeded) {
        await gatherLogs(bot, ctx, Math.min(36, logsNeeded + 4));
      }
      await ctx.craftPlanks(planksNeeded);
    }
    const table = await ctx.ensureTableAndSticks(0);
    if (table) {
      await ctx.craftItem('chest', Math.min(batch, Math.floor(ctx.countSuffix('_planks') / 8)), table);
    }
    return ctx.countItem('chest') > 0;
  }

  // Torches
  if (itemName === 'torch') {
    await gatherFuel(bot, ctx, Math.max(4, Math.ceil(deficit / 4)));
    if (ctx.countItem('stick') < 8) {
      if (ctx.countSuffix('_planks') < 4) await gatherLogs(bot, ctx, 4);
      await ctx.craftPlanks(4);
      await ctx.craftItem('stick', 2, null);
    }
    await ctx.craftItem('torch', Math.min(16, Math.ceil(deficit / 4)), null);
    return ctx.countItem('torch') > 0;
  }

  // Ladders (7 sticks -> 3 ladders)
  if (itemName === 'ladder') {
    const sets = Math.min(8, Math.ceil(deficit / 3));
    const sticksNeeded = sets * 7;
    if (ctx.countItem('stick') < sticksNeeded) {
      const planksNeeded = Math.ceil(sticksNeeded / 2);
      if (ctx.countSuffix('_planks') < planksNeeded) {
        await gatherLogs(bot, ctx, Math.ceil(planksNeeded / 4) + 2);
        await ctx.craftPlanks(planksNeeded);
      }
      await ctx.craftItem('stick', Math.ceil(sticksNeeded / 4), null);
    }
    const table = await ctx.ensureTableAndSticks(0);
    if (table) await ctx.craftItem('ladder', sets, table);
    return ctx.countItem('ladder') > 0;
  }

  // Stairs & Doors
  if (itemName === 'oak_stairs' || itemName === 'oak_door') {
    if (ctx.countSuffix('_planks') < 16) {
      await gatherLogs(bot, ctx, 6);
      await ctx.craftPlanks(20);
    }
    const table = await ctx.ensureTableAndSticks(0);
    if (table) await ctx.craftItem(itemName, Math.min(4, deficit), table);
    return ctx.countItem(itemName) > 0;
  }

  // Crafting Table / Furnace
  if (itemName === 'crafting_table') {
    if (ctx.countSuffix('_planks') < 4) { await gatherLogs(bot, ctx, 2); await ctx.craftPlanks(4); }
    return ctx.craftItem('crafting_table', 1, null);
  }
  if (itemName === 'furnace') {
    if (ctx.countItem('cobblestone') < 8) await gatherStoneAtQuarry(bot, ctx, 12);
    const table = await ctx.ensureTableAndSticks(0);
    return table ? ctx.craftItem('furnace', 1, table) : false;
  }

  // Glass Panes: dig sand -> smelt -> craft glass_pane
  if (itemName === 'glass_pane') {
    if (ctx.countItem('glass') < 6) {
      if (ctx.countItem('sand') < 6) {
        await ensureBasicTools(bot, ctx, false, false, true);
        for (let i = 0; i < 8; i++) {
          if (ctx.countItem('sand') >= 6) break;
          const got = await ctx.mineBlock((b) => b && b.name === 'sand', 'sand', SHOVELS, true, 48, false);
          if (!got) break;
        }
      }
      if (ctx.countItem('sand') >= 6) {
        await gatherFuel(bot, ctx, 2);
        await ctx.smeltItems('sand', 6);
      }
    }
    if (ctx.countItem('glass') >= 6) {
      const table = await ctx.ensureTableAndSticks(0);
      if (table) await ctx.craftItem('glass_pane', 1, table);
    }
    return ctx.countItem('glass_pane') > 0;
  }

  // Royal Bed: find wool or shear/hunt sheep
  if (itemName === 'white_bed' || itemName === '*_bed') {
    if (ctx.countSuffix('_bed') > 0) return true;
    const wool = bot.inventory.items().find((i) => i.name.endsWith('_wool') && i.count >= 3);
    if (wool) {
      if (ctx.countSuffix('_planks') < 3) { await gatherLogs(bot, ctx, 2); await ctx.craftPlanks(4); }
      const table = await ctx.ensureTableAndSticks(0);
      if (table) return ctx.craftItem(wool.name.replace('_wool', '_bed'), 1, table);
    }
    // Hunt nearby sheep for wool
    const sheep = bot.nearestEntity((e) => e && (e.name || '').toLowerCase() === 'sheep' && e.position.distanceTo(bot.entity.position) <= 48);
    if (sheep) {
      ctx.setStage('Gathering wool for Royal Bed');
      await ctx.gotoSafe(new GoalNear(sheep.position.x, sheep.position.y, sheep.position.z, 2), true, 8000);
      await ctx.equipBest(['diamond_sword', 'iron_sword', 'stone_sword', 'wooden_sword']);
      for (let hit = 0; hit < 6 && sheep.isValid; hit++) {
        try { bot.attack(sheep); } catch (_) {}
        await sleep(550);
      }
      await ctx.collectNearbyDrops(bot.entity.position, 6);
    }
    return ctx.countSuffix('_bed') > 0;
  }

  return false;
}

module.exports = {
  PICKAXES,
  AXES,
  SHOVELS,
  countMatching,
  ensureQuarryLocation,
  ensureBasicTools,
  gatherLogs,
  gatherStoneAtQuarry,
  gatherFiller,
  gatherFuel,
  acquireMaterial
};
