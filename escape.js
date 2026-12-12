const { Vec3 } = require('vec3');
const { goals: { GoalNear, GoalY } } = require('mineflayer-pathfinder');
const { saveBrain, toVec3, isInsideCastleFootprint } = require('./brain');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HAZARDS = new Set(['lava', 'flowing_lava', 'fire', 'soul_fire', 'magma_block', 'cactus', 'sweet_berry_bush']);
const FALLING_BLOCKS = new Set(['sand', 'red_sand', 'gravel', 'concrete_powder']);
const LIQUIDS = new Set(['water', 'flowing_water', 'lava', 'flowing_lava']);

function hasOpenSky(bot, pos = null) {
  if (!bot.entity) return true;
  const p = (pos || bot.entity.position).floored();
  let solidCount = 0;
  for (let dy = 2; dy <= 28; dy++) {
    const b = bot.blockAt(p.offset(0, dy, 0));
    if (!b) continue;
    if (b.boundingBox === 'block' && !b.name.endsWith('_leaves')) {
      solidCount++;
      if (solidCount >= 2) return false;
    }
  }
  return true;
}

function isTrappedInPit(bot) {
  if (!bot.entity) return false;
  const p = bot.entity.position.floored();
  let blockedSides = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const b1 = bot.blockAt(p.offset(dx, 0, dz));
    const b2 = bot.blockAt(p.offset(dx, 1, dz));
    if ((b1 && b1.boundingBox === 'block') && (b2 && b2.boundingBox === 'block')) {
      blockedSides++;
    }
  }
  return blockedSides >= 4;
}

function isSuffocating(bot) {
  if (!bot.entity) return false;
  const head = bot.blockAt(bot.entity.position.offset(0, 1.5, 0).floored());
  return !!(head && head.boundingBox === 'block' && head.name !== 'air');
}

function isInLiquid(bot) {
  if (!bot.entity) return null;
  const feet = bot.blockAt(bot.entity.position.floored());
  const head = bot.blockAt(bot.entity.position.offset(0, 1, 0).floored());
  if (feet && (feet.name === 'lava' || feet.name === 'flowing_lava')) return 'lava';
  if (head && (head.name === 'lava' || head.name === 'flowing_lava')) return 'lava';
  if (feet && (feet.name === 'water' || feet.name === 'flowing_water')) return 'water';
  if (head && (head.name === 'water' || head.name === 'flowing_water')) return 'water';
  return null;
}

async function digSafely(bot, ctx, pos) {
  const b = bot.blockAt(pos);
  if (!b || b.name === 'air' || b.name === 'bedrock' || b.boundingBox !== 'block') return true;
  // Probe above for lava before digging
  const above = bot.blockAt(pos.offset(0, 1, 0));
  if (above && (above.name === 'lava' || above.name === 'flowing_lava')) return false;

  if (b.name.includes('dirt') || b.name.includes('sand') || b.name.includes('gravel') || b.name.includes('grass')) {
    await ctx.equipBest(['diamond_shovel', 'iron_shovel', 'stone_shovel', 'wooden_shovel']);
  } else if (b.name.endsWith('_log') || b.name.endsWith('_planks')) {
    await ctx.equipBest(['diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe']);
  } else {
    await ctx.equipBest(['netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe']);
  }

  try {
    await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
    await bot.dig(b);
    return true;
  } catch (_) {
    return false;
  }
}

async function placeFillerAt(bot, pos) {
  const cur = bot.blockAt(pos);
  if (cur && cur.boundingBox === 'block') return true;
  const filler = bot.inventory.items().find((i) =>
    ['cobblestone', 'dirt', 'cobbled_deepslate', 'netherrack', 'andesite', 'diorite', 'granite', 'stone'].includes(i.name)
  );
  if (!filler) return false;

  const dirs = [
    new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1), new Vec3(0, 0, -1)
  ];
  for (const d of dirs) {
    const ref = bot.blockAt(pos.plus(d));
    if (ref && ref.boundingBox === 'block') {
      try {
        await bot.equip(filler, 'hand');
        await bot.placeBlock(ref, d.scaled(-1));
        await sleep(100);
        return true;
      } catch (_) {}
    }
  }
  return false;
}

// Emergency suffocation / liquid rescue (runs on every brain tick)
async function handleImmediateHazard(bot, ctx) {
  if (!bot.entity) return false;

  // 1. Suffocating in sand/gravel/blocks -> immediately dig head & feet
  if (isSuffocating(bot)) {
    ctx.setStage('Escaping suffocation');
    ctx.addLog('🚨 Suffocating inside block — digging free!');
    bot.pathfinder.setGoal(null);
    const p = bot.entity.position.floored();
    await digSafely(bot, ctx, p.offset(0, 1, 0));
    await digSafely(bot, ctx, p.offset(0, 2, 0));
    return true;
  }

  // 2. In lava or deep water -> swim up and move to solid dry ground
  const liq = isInLiquid(bot);
  if (liq === 'lava') {
    ctx.setStage('Escaping lava!');
    ctx.addLog('🔥 Lava detected! Escaping immediately...');
    bot.setControlState('jump', true);
    bot.setControlState('sprint', true);
    const safeBlock = bot.findBlock({
      matching: (b) => b && b.boundingBox === 'block' && !HAZARDS.has(b.name) &&
        bot.blockAt(b.position.offset(0, 1, 0))?.name === 'air',
      maxDistance: 10
    });
    if (safeBlock) {
      await ctx.gotoSafe(new GoalNear(safeBlock.position.x, safeBlock.position.y + 1, safeBlock.position.z, 0), true, 4000, false);
    }
    bot.clearControlStates();
    return true;
  }

  if (liq === 'water' && !hasOpenSky(bot)) {
    ctx.setStage('Swimming out of flooded cave');
    bot.setControlState('jump', true);
    await sleep(900);
    bot.setControlState('jump', false);
    return true;
  }

  return false;
}

// Check if overhead column has safe path to pillar straight up
function canSafePillarOut(bot, maxHeight = 14) {
  const p = bot.entity.position.floored();
  let solidAbove = 0;
  for (let dy = 2; dy <= maxHeight; dy++) {
    const b = bot.blockAt(p.offset(0, dy, 0));
    if (!b) return false;
    if (LIQUIDS.has(b.name) || HAZARDS.has(b.name) || FALLING_BLOCKS.has(b.name)) return false;
    if (b.boundingBox === 'block') solidAbove++;
    else if (solidAbove > 0 && dy >= 4) {
      // Check if open sky above this opening
      if (hasOpenSky(bot, p.offset(0, dy, 0))) return true;
    }
  }
  return false;
}

// Pick safest horizontal direction for diagonal staircase escape
function pickBestEscapeDirection(bot, ctx) {
  const p = bot.entity.position.floored();
  const target = ctx.brain.castleOrigin || ctx.brain.village || ctx.brain.spawn;
  const candidates = [
    new Vec3(1, 0, 0),
    new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1),
    new Vec3(0, 0, -1)
  ];

  let best = candidates[0];
  let bestScore = -Infinity;

  for (const dir of candidates) {
    let score = 0;
    // Favor direction toward home/village
    if (target) {
      const toHome = new Vec3(target.x - p.x, 0, target.z - p.z);
      score += (dir.x * toHome.x + dir.z * toHome.z) * 0.05;
    }
    // Inspect 4 blocks along this diagonal up
    for (let step = 1; step <= 4; step++) {
      for (let dy = 0; dy <= 3; dy++) {
        const b = bot.blockAt(p.offset(dir.x * step, step + dy - 1, dir.z * step));
        if (!b) continue;
        if (HAZARDS.has(b.name) || b.name === 'lava' || b.name === 'flowing_lava') score -= 500;
        if (b.name === 'water' || b.name === 'flowing_water') score -= 120;
        if (FALLING_BLOCKS.has(b.name)) score -= 40;
        if (b.name === 'bedrock') score -= 1000;
        if (b.name === 'air') score += 4;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = dir;
    }
  }
  return best;
}

/**
 * Master Underground / Cave / Pit Escape Engine
 * Returns true if an escape maneuver was executed.
 */
async function escapeIfTrapped(bot, ctx, forceEscape = false) {
  if (!bot.entity || bot.game.dimension !== 'minecraft:overworld') return false;
  if (await handleImmediateHazard(bot, ctx)) return true;

  const pos = bot.entity.position.floored();

  // Do NOT trigger cave escape if we are safely inside our own Castle Keep!
  if (!forceEscape && isInsideCastleFootprint(ctx.brain, pos, 1) && pos.y >= (ctx.brain.castleOrigin?.y || 60) - 2) {
    return false;
  }

  const trappedInPit = isTrappedInPit(bot);
  const skyVisible = hasOpenSky(bot, pos);
  const deepUnderground = pos.y < 58 && !skyVisible;

  if (!forceEscape && !trappedInPit && !deepUnderground) {
    return false;
  }

  ctx.setStage('Escaping cave / pit to surface');
  ctx.addLog(`🧗 Stuck underground at (${pos.x}, ${pos.y}, ${pos.z}) — executing smart escape!`);
  bot.pathfinder.setGoal(null);

  // TIER 1: Navigate to nearest verified surface breadcrumb or castle/village surface
  const surfaceTargets = [];
  if (ctx.brain.breadcrumbs.length > 0) {
    const sorted = [...ctx.brain.breadcrumbs]
      .sort((a, b) => toVec3(a).distanceTo(pos) - toVec3(b).distanceTo(pos))
      .slice(0, 3);
    surfaceTargets.push(...sorted);
  }
  if (ctx.brain.castleOrigin) surfaceTargets.push(ctx.brain.castleOrigin);
  if (ctx.brain.village) surfaceTargets.push(ctx.brain.village);

  for (const st of surfaceTargets) {
    const v = toVec3(st);
    if (v.distanceTo(pos) <= 90) {
      const ok = await ctx.gotoSafe(new GoalNear(v.x, Math.max(64, v.y), v.z, 2), true, 16000, false);
      if (ok && hasOpenSky(bot)) {
        ctx.brain.stats.escapesCompleted++;
        saveBrain(ctx.brain);
        ctx.addLog('☀ Escaped to surface via breadcrumb memory!');
        return true;
      }
    }
  }

  // TIER 2: Direct vertical skylight pillar if thin ceiling & plenty of filler blocks
  const fillerCount = bot.inventory.items()
    .filter((i) => ['cobblestone', 'dirt', 'cobbled_deepslate', 'netherrack'].includes(i.name))
    .reduce((s, i) => s + i.count, 0);

  if ((trappedInPit || canSafePillarOut(bot, 14)) && fillerCount >= 8) {
    ctx.setStage('Pillaring up to surface');
    for (let step = 0; step < 14; step++) {
      if (!ctx.isRunning() || ctx.isPaused() || hasOpenSky(bot)) break;
      const p = bot.entity.position.floored();
      // Dig headroom above
      const okHead = await digSafely(bot, ctx, p.offset(0, 2, 0));
      if (!okHead) break;
      // Jump and place block beneath feet
      const filler = bot.inventory.items().find((i) =>
        ['cobblestone', 'dirt', 'cobbled_deepslate', 'netherrack'].includes(i.name)
      );
      if (!filler) break;
      const under = bot.blockAt(p.offset(0, -1, 0));
      if (under && under.boundingBox === 'block') {
        try {
          await bot.equip(filler, 'hand');
          bot.setControlState('jump', true);
          await sleep(180);
          await bot.placeBlock(under, new Vec3(0, 1, 0));
          await sleep(160);
        } catch (_) {
        } finally {
          bot.setControlState('jump', false);
        }
      }
    }
    if (hasOpenSky(bot)) {
      ctx.brain.stats.escapesCompleted++;
      saveBrain(ctx.brain);
      ctx.addLog('☀ Pillared straight out to open sky!');
      return true;
    }
  }

  // TIER 3: Smart 1x3 Diagonal Staircase Tunnel to Surface (lava/gravel/gap safe)
  ctx.setStage('Digging safe staircase to surface');
  let dir = pickBestEscapeDirection(bot, ctx);

  for (let step = 0; step < 24; step++) {
    if (!ctx.isRunning() || ctx.isPaused()) break;
    if (hasOpenSky(bot) && bot.entity.position.y >= 60) {
      ctx.brain.stats.escapesCompleted++;
      saveBrain(ctx.brain);
      ctx.addLog(`☀ Broke out to surface at Y=${Math.floor(bot.entity.position.y)}!`);
      return true;
    }

    const p = bot.entity.position.floored();
    const nextBase = p.plus(dir);

    // Check if hazard ahead -> turn 90 degrees
    const hazardAhead = [0, 1, 2, 3].some((dy) => {
      const b = bot.blockAt(nextBase.offset(0, dy, 0));
      return b && (HAZARDS.has(b.name) || b.name === 'lava' || b.name === 'flowing_lava');
    });
    if (hazardAhead) {
      dir = new Vec3(-dir.z, 0, dir.x); // Rotate 90 deg safely
      ctx.addLog('⚠ Lava ahead in tunnel — turning staircase safely');
      continue;
    }

    // Clear 3-high headroom above current & next step so player walks smoothly upward
    await digSafely(bot, ctx, p.offset(0, 2, 0));
    await digSafely(bot, ctx, nextBase.offset(0, 1, 0));
    await digSafely(bot, ctx, nextBase.offset(0, 2, 0));
    await digSafely(bot, ctx, nextBase.offset(0, 3, 0));

    // Ensure solid stepping block at nextBase (dy = 0)
    const stepBlock = bot.blockAt(nextBase);
    if (!stepBlock || stepBlock.boundingBox !== 'block') {
      await placeFillerAt(bot, nextBase);
    }

    // Place torch every 6 steps if carrying torches
    if (step > 0 && step % 6 === 0) {
      const torch = bot.inventory.items().find((i) => i.name === 'torch');
      const floor = bot.blockAt(p.offset(0, -1, 0));
      if (torch && floor && floor.boundingBox === 'block') {
        try {
          await bot.equip(torch, 'hand');
          await bot.placeBlock(floor, new Vec3(0, 1, 0));
        } catch (_) {}
      }
    }

    // Step up onto next stair
    await ctx.gotoSafe(new GoalNear(nextBase.x, nextBase.y + 1, nextBase.z, 0), true, 4500, false);
  }

  // Final pathfinder push upward to Y >= 64
  await ctx.gotoSafe(new GoalY(66), true, 12000, false);
  return true;
}

module.exports = {
  hasOpenSky,
  isTrappedInPit,
  isSuffocating,
  isInLiquid,
  handleImmediateHazard,
  escapeIfTrapped
};
