const { Vec3 } = require('vec3');
const { goals: { GoalNear } } = require('mineflayer-pathfinder');
const { saveBrain, toVec3, fromVec3, recordOreVein, setWaypoint } = require('./brain');
const { PICKAXES } = require('./materials');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VALUABLE_ORES = new Set([
  'coal_ore', 'deepslate_coal_ore',
  'iron_ore', 'deepslate_iron_ore',
  'gold_ore', 'deepslate_gold_ore',
  'diamond_ore', 'deepslate_diamond_ore',
  'emerald_ore', 'deepslate_emerald_ore',
  'redstone_ore', 'deepslate_redstone_ore',
  'lapis_ore', 'deepslate_lapis_ore',
  'obsidian'
]);

// Scan surroundings and save visible ore veins into long-term brain memory!
function scanAndRememberOres(bot, ctx) {
  if (!bot.entity || bot.game.dimension !== 'minecraft:overworld') return;
  const found = bot.findBlocks({
    matching: (b) => b && VALUABLE_ORES.has(b.name),
    maxDistance: 28,
    count: 6
  });
  for (const pos of found) {
    const b = bot.blockAt(pos);
    if (b) recordOreVein(ctx.brain, pos, b.name);
  }
}

async function equipBestArmor(bot) {
  const slots = [
    ['head', ['netherite_helmet', 'diamond_helmet', 'iron_helmet', 'chainmail_helmet', 'golden_helmet', 'leather_helmet']],
    ['torso', ['netherite_chestplate', 'diamond_chestplate', 'iron_chestplate', 'chainmail_chestplate', 'golden_chestplate', 'leather_chestplate']],
    ['legs', ['netherite_leggings', 'diamond_leggings', 'iron_leggings', 'chainmail_leggings', 'golden_leggings', 'leather_leggings']],
    ['feet', ['netherite_boots', 'diamond_boots', 'iron_boots', 'chainmail_boots', 'golden_boots', 'leather_boots']],
    ['off-hand', ['shield']]
  ];
  for (const [dest, names] of slots) {
    for (const n of names) {
      const item = bot.inventory.items().find((i) => i.name === n);
      if (item) {
        try { await bot.equip(item, dest); } catch (_) {}
        break;
      }
    }
  }
}

async function upgradeGearAndMine(bot, ctx) {
  await equipBestArmor(bot);
  scanAndRememberOres(bot, ctx);

  // Craft diamond tools & armor
  if (ctx.countItem('diamond') >= 2) {
    const table = await ctx.ensureTableAndSticks(4);
    if (table) {
      if (ctx.countItem('diamond_pickaxe') === 0 && ctx.countItem('diamond') >= 3) await ctx.craftItem('diamond_pickaxe', 1, table);
      if (ctx.countItem('diamond_sword') === 0 && ctx.countItem('diamond') >= 2) await ctx.craftItem('diamond_sword', 1, table);
      if (ctx.countItem('diamond_axe') === 0 && ctx.countItem('diamond') >= 3) await ctx.craftItem('diamond_axe', 1, table);
      if (ctx.countItem('diamond_chestplate') === 0 && ctx.countItem('diamond') >= 8) await ctx.craftItem('diamond_chestplate', 1, table);
      if (ctx.countItem('diamond_leggings') === 0 && ctx.countItem('diamond') >= 7) await ctx.craftItem('diamond_leggings', 1, table);
      if (ctx.countItem('diamond_helmet') === 0 && ctx.countItem('diamond') >= 5) await ctx.craftItem('diamond_helmet', 1, table);
      if (ctx.countItem('diamond_boots') === 0 && ctx.countItem('diamond') >= 4) await ctx.craftItem('diamond_boots', 1, table);
      await equipBestArmor(bot);
    }
  }

  // Craft iron tools & armor
  if (ctx.countItem('iron_ingot') >= 3) {
    const table = await ctx.ensureTableAndSticks(4);
    if (table) {
      if (!ctx.hasAny(['diamond_pickaxe', 'iron_pickaxe']) && ctx.countItem('iron_ingot') >= 3) await ctx.craftItem('iron_pickaxe', 1, table);
      if (!ctx.hasAny(['diamond_sword', 'iron_sword']) && ctx.countItem('iron_ingot') >= 2) await ctx.craftItem('iron_sword', 1, table);
      if (!ctx.hasAny(['diamond_axe', 'iron_axe']) && ctx.countItem('iron_ingot') >= 3) await ctx.craftItem('iron_axe', 1, table);
      if (!ctx.hasAny(['diamond_chestplate', 'iron_chestplate']) && ctx.countItem('iron_ingot') >= 8) await ctx.craftItem('iron_chestplate', 1, table);
      if (!ctx.hasAny(['diamond_leggings', 'iron_leggings']) && ctx.countItem('iron_ingot') >= 7) await ctx.craftItem('iron_leggings', 1, table);
      if (!ctx.hasAny(['diamond_helmet', 'iron_helmet']) && ctx.countItem('iron_ingot') >= 5) await ctx.craftItem('iron_helmet', 1, table);
      if (!ctx.hasAny(['diamond_boots', 'iron_boots']) && ctx.countItem('iron_ingot') >= 4) await ctx.craftItem('iron_boots', 1, table);
      await equipBestArmor(bot);
    }
  }

  // Return to remembered unmined ore veins if we have the right pickaxe!
  const hasIronPick = ctx.hasAny(['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']);
  const hasDiaPick = ctx.hasAny(['diamond_pickaxe', 'netherite_pickaxe']);

  const candidateVein = ctx.brain.oreVeins.find((v) => {
    if (v.mined) return false;
    if (v.name === 'obsidian' && !hasDiaPick) return false;
    if ((v.name.includes('diamond') || v.name.includes('gold') || v.name.includes('emerald')) && !hasIronPick) return false;
    return bot.entity.position.distanceTo(toVec3(v)) <= 64;
  });

  if (candidateVein) {
    const vp = toVec3(candidateVein);
    const ok = await ctx.mineBlockAt(vp, candidateVein.name, PICKAXES, true, true);
    candidateVein.mined = true;
    saveBrain(ctx.brain);
    if (ok) return true;
  }

  return false;
}

// Automated Hydrated Wheat Farm outside the Castle East Gate
async function manageWheatFarm(bot, ctx) {
  if (!ctx.brain.castleOrigin || !ctx.brain.terraform.done) return false;
  const origin = toVec3(ctx.brain.castleOrigin);
  if (!ctx.brain.farmOrigin) {
    ctx.brain.farmOrigin = fromVec3(origin.offset(24, 0, 0));
    setWaypoint(ctx.brain, 'farm', ctx.brain.farmOrigin, 'overworld', 'Castle Wheat Farm');
  }
  const farm = toVec3(ctx.brain.farmOrigin);

  const matureWheatPos = bot.findBlocks({
    matching: (b) => b && b.name === 'wheat',
    maxDistance: 36,
    count: 60
  }).find((p) => p.distanceTo(farm) <= 10 && bot.blockAt(p)?.metadata === 7);

  const matureWheat = matureWheatPos ? bot.blockAt(matureWheatPos) : null;

  if (matureWheat) {
    ctx.setStage('Harvesting & replanting castle farm');
    const wPos = matureWheat.position.clone();
    await ctx.gotoSafe(new GoalNear(wPos.x, wPos.y, wPos.z, 2), false, 8000);
    try {
      await bot.dig(matureWheat);
      await sleep(250);
      await ctx.collectNearbyDrops(wPos, 4);
      const soil = bot.blockAt(wPos.offset(0, -1, 0));
      const seeds = bot.inventory.items().find((i) => i.name === 'wheat_seeds');
      if (soil && soil.name === 'farmland' && seeds) {
        await bot.equip(seeds, 'hand');
        await bot.placeBlock(soil, new Vec3(0, 1, 0));
      }
    } catch (_) {}
    return true;
  }

  if (!ctx.brain.farmBuilt && ctx.countItem('wheat_seeds') >= 6 && ctx.brain.build.phase >= 4) {
    ctx.setStage('Establishing castle wheat farm');
    let hoe = bot.inventory.items().find((i) => i.name.endsWith('_hoe'));
    if (!hoe) {
      const table = await ctx.ensureTableAndSticks(2);
      if (table) {
        await ctx.craftItem('stone_hoe', 1, table) || await ctx.craftItem('wooden_hoe', 1, table);
        hoe = bot.inventory.items().find((i) => i.name.endsWith('_hoe'));
      }
    }
    if (!hoe) return false;

    await ctx.gotoSafe(new GoalNear(farm.x, farm.y, farm.z, 3), true, 12000);
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        if (dx === 0 && dz === 0) continue;
        if (ctx.countItem('wheat_seeds') === 0) break;
        const soilPos = farm.offset(dx, -1, dz);
        const soil = bot.blockAt(soilPos);
        const above = bot.blockAt(farm.offset(dx, 0, dz));
        if (!soil || !above || above.name !== 'air') continue;
        if (soil.name === 'grass_block' || soil.name === 'dirt') {
          await ctx.gotoSafe(new GoalNear(soilPos.x, soilPos.y + 1, soilPos.z, 2), false, 4000);
          try { await bot.equip(hoe, 'hand'); await bot.activateBlock(soil, new Vec3(0, 1, 0)); await sleep(100); } catch (_) {}
        }
        const tilled = bot.blockAt(soilPos);
        const seeds = bot.inventory.items().find((i) => i.name === 'wheat_seeds');
        if (tilled && tilled.name === 'farmland' && seeds) {
          try { await bot.equip(seeds, 'hand'); await bot.placeBlock(tilled, new Vec3(0, 1, 0)); await sleep(80); } catch (_) {}
        }
      }
    }
    ctx.brain.farmBuilt = true;
    saveBrain(ctx.brain, true);
    ctx.addLog('🌾 Castle wheat farm established!');
    return true;
  }

  return false;
}

// Nether Portal & Expedition with Dual-Dimension Coordinate Memory
async function netherExpedition(bot, ctx) {
  if (!ctx.brain.castleOrigin || !ctx.brain.build.done) return false;

  if (bot.game.dimension === 'minecraft:the_nether') {
    if (!ctx.brain.netherPortal) {
      const portalBlock = bot.findBlock({ matching: (b) => b.name === 'nether_portal', maxDistance: 16 });
      ctx.brain.netherPortal = fromVec3(portalBlock ? portalBlock.position : bot.entity.position);
      setWaypoint(ctx.brain, 'nether_portal', ctx.brain.netherPortal, 'the_nether', 'Return portal to Overworld Castle');
      ctx.addLog(`🔥 Saved Nether portal at (${ctx.brain.netherPortal.x}, ${ctx.brain.netherPortal.y}, ${ctx.brain.netherPortal.z})`);
    }

    if (Date.now() - ctx.brain.lastNetherTrip < 180000) {
      const got = await ctx.mineBlock(
        (b) => b && ['nether_quartz_ore', 'nether_gold_ore', 'glowstone', 'ancient_debris'].includes(b.name),
        'Nether ore',
        PICKAXES,
        true,
        36,
        true
      );
      if (got) return true;
    }

    ctx.setStage('Returning home from Nether');
    const np = toVec3(ctx.brain.netherPortal);
    await ctx.gotoSafe(new GoalNear(np.x, np.y, np.z, 0), true, 25000);
    await sleep(4500);
    return true;
  }

  // Build Nether Portal in the Castle North Courtyard once obsidian & flint_and_steel are gathered
  if (!ctx.brain.portalBuilt && ctx.countItem('obsidian') >= 10 && ctx.countItem('flint_and_steel') > 0) {
    ctx.setStage('Building Castle Courtyard Nether Portal');
    const origin = toVec3(ctx.brain.castleOrigin);
    const pOrigin = origin.offset(-2, 0, -13);
    await ctx.gotoSafe(new GoalNear(pOrigin.x, pOrigin.y, pOrigin.z, 3), true, 12000);

    const frame = [
      [1, 0, 0], [2, 0, 0], [0, 1, 0], [3, 1, 0],
      [0, 2, 0], [3, 2, 0], [0, 3, 0], [3, 3, 0],
      [1, 4, 0], [2, 4, 0]
    ];
    for (const [dx, dy, dz] of frame) {
      const pos = pOrigin.offset(dx, dy, dz);
      const obs = bot.inventory.items().find((i) => i.name === 'obsidian');
      const ref = bot.blockAt(pos.offset(0, -1, 0)) || bot.blockAt(pos.offset(1, 0, 0)) || bot.blockAt(pos.offset(-1, 0, 0));
      if (obs && ref && ref.boundingBox === 'block') {
        try { await bot.equip(obs, 'hand'); await bot.placeBlock(ref, pos.minus(ref.position)); await sleep(120); } catch (_) {}
      }
    }

    const flint = bot.inventory.items().find((i) => i.name === 'flint_and_steel');
    const base = bot.blockAt(pOrigin.offset(1, 0, 0));
    if (flint && base) {
      try {
        await bot.equip(flint, 'hand');
        await bot.activateBlock(base, new Vec3(0, 1, 0));
        await sleep(500);
        ctx.brain.overworldPortal = fromVec3(pOrigin.offset(1, 1, 0));
        ctx.brain.portalBuilt = true;
        setWaypoint(ctx.brain, 'portal', ctx.brain.overworldPortal, 'overworld', 'Castle Courtyard Nether Portal');
        ctx.addLog('🟣 Built & lit Castle Nether Portal!');
      } catch (_) {}
    }
    return true;
  }

  return false;
}

module.exports = {
  scanAndRememberOres,
  equipBestArmor,
  upgradeGearAndMine,
  manageWheatFarm,
  netherExpedition
};
