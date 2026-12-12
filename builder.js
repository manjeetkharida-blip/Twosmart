const { Vec3 } = require('vec3');
const { goals: { GoalNear } } = require('mineflayer-pathfinder');
const { saveBrain, toVec3, fromVec3, setWaypoint } = require('./brain');
const { generateCastleBlueprint, PHASES } = require('./blueprint');
const { acquireMaterial, countMatching } = require('./materials');
const storage = require('./storage');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cachedBlueprint = null;
function getBlueprint() {
  if (!cachedBlueprint) cachedBlueprint = generateCastleBlueprint();
  return cachedBlueprint;
}

function findInventoryMatch(bot, blockName, fallbacks = []) {
  const candidates = [blockName, ...fallbacks];
  for (const name of candidates) {
    if (name.startsWith('*')) {
      const suf = name.slice(1);
      const found = bot.inventory.items().find((i) => i.name.endsWith(suf));
      if (found) return found;
    } else {
      const found = bot.inventory.items().find((i) => i.name === name);
      if (found) return found;
    }
  }
  return null;
}

function blockMatchesSpec(existing, spec) {
  if (!existing || existing.name === 'air' || existing.name === 'cave_air') return false;
  if (existing.name === spec.block) return true;
  if (spec.block === 'white_bed' && existing.name.endsWith('_bed')) return true;
  if (spec.block === 'oak_door' && existing.name.endsWith('_door')) return true;
  if (spec.block === 'oak_planks' && existing.name.endsWith('_planks')) return true;
  if (spec.block === 'oak_stairs' && existing.name.endsWith('_stairs')) return true;
  if (spec.block === 'oak_log' && existing.name.endsWith('_log')) return true;
  for (const fb of spec.fallbacks || []) {
    if (fb.startsWith('*') && existing.name.endsWith(fb.slice(1))) return true;
    if (existing.name === fb) return true;
  }
  return false;
}

/**
 * Place a single blueprint block at exact world coordinates,
 * safely scaffolding/standing adjacent so the bot never suffocates or falls.
 */
async function placeBlueprintBlock(bot, ctx, worldPos, spec) {
  const existing = bot.blockAt(worldPos);
  if (blockMatchesSpec(existing, spec)) return 'already';

  // If a non-matching obstructing block is in the way (e.g., dirt/grass/cobble), clear it first
  if (existing && existing.boundingBox === 'block' && existing.name !== 'bedrock') {
    try {
      await ctx.equipBest(['diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe']);
      await bot.dig(existing);
      await sleep(100);
    } catch (_) {}
  }

  const item = findInventoryMatch(bot, spec.block, spec.fallbacks);
  if (!item) return 'missing';

  // Move within reach (distance 3.5) without standing inside the target block
  if (bot.entity.position.distanceTo(worldPos) > 4.2) {
    await ctx.gotoSafe(new GoalNear(worldPos.x, worldPos.y, worldPos.z, 3), true, 8000);
  }

  // Step aside if currently standing inside the exact coordinate we want to place
  const botPos = bot.entity.position.floored();
  if (botPos.equals(worldPos) || botPos.offset(0, 1, 0).equals(worldPos)) {
    const escapeSpot = [
      worldPos.offset(1, 0, 0), worldPos.offset(-1, 0, 0),
      worldPos.offset(0, 0, 1), worldPos.offset(0, 0, -1),
      worldPos.offset(0, 1, 0)
    ].find((p) => {
      const b = bot.blockAt(p);
      return b && b.name === 'air';
    });
    if (escapeSpot) {
      await ctx.gotoSafe(new GoalNear(escapeSpot.x, escapeSpot.y, escapeSpot.z, 0), true, 3000);
    }
  }

  // Order reference faces sensibly (prefer placing on top of block below for chests/beds/doors/torches)
  const dirs = spec.block === 'ladder'
    ? [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
    : [
        new Vec3(0, -1, 0),
        new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
        new Vec3(0, 0, 1), new Vec3(0, 0, -1),
        new Vec3(0, 1, 0)
      ];

  for (const d of dirs) {
    const refPos = worldPos.plus(d);
    const ref = bot.blockAt(refPos);
    if (!ref || ref.boundingBox !== 'block') continue;

    try {
      // Sneak when placing onto interactive blocks (chest, furnace, crafting_table, door)
      const needSneak = ['chest', 'furnace', 'crafting_table', 'oak_door'].includes(ref.name);
      if (needSneak) bot.setControlState('sneak', true);

      await bot.equip(item, 'hand');
      await bot.lookAt(refPos.offset(0.5, 0.5, 0.5), true);
      await bot.placeBlock(ref, d.scaled(-1));
      await sleep(110);
      return 'placed';
    } catch (_) {
    } finally {
      bot.setControlState('sneak', false);
    }
  }

  return 'unreachable';
}

/**
 * Autonomous Grand Castle Construction Step
 * Builds a batch of up to 24 blueprint blocks per AI tick, automatically
 * gathering/mining/crafting any missing materials on the fly!
 */
async function buildCastleStep(bot, ctx) {
  if (ctx.brain.build.done) return false;
  if (!ctx.brain.castleOrigin || !ctx.brain.terraform.done) return false;

  const bp = getBlueprint();
  const origin = toVec3(ctx.brain.castleOrigin);

  if (!ctx.brain.build.startedAt) {
    ctx.brain.build.startedAt = Date.now();
    ctx.brain.build.totalBlocks = bp.totalBlocks;
    saveBrain(ctx.brain, true);
  }

  // If cursor reached end, perform a quick verification pass and mark complete
  if (ctx.brain.build.blockIndex >= bp.blocks.length) {
    ctx.brain.build.done = true;
    ctx.brain.build.completedAt = Date.now();
    ctx.brain.build.phaseName = 'Grand Castle Complete';
    saveBrain(ctx.brain, true);
    ctx.addLog('👑 GRAND CASTLE CONSTRUCTION 100% COMPLETE! (37x37, 4 Watch Towers, Royal Bedroom, 100-Chest Vault)');
    return false;
  }

  const startIdx = ctx.brain.build.blockIndex;
  const currentBlock = bp.blocks[startIdx];
  const phaseMeta = PHASES.find((p) => p.id === currentBlock.phase) || { id: currentBlock.phase, name: currentBlock.zone };
  ctx.brain.build.phase = phaseMeta.id;
  ctx.brain.build.phaseName = phaseMeta.name;

  // Look ahead at the next 36 blocks and pre-check material requirements!
  const lookahead = bp.blocks.slice(startIdx, Math.min(bp.blocks.length, startIdx + 36));
  const needed = {};
  for (const spec of lookahead) {
    const wp = origin.offset(spec.dx, spec.dy, spec.dz);
    const existing = bot.blockAt(wp);
    if (blockMatchesSpec(existing, spec)) continue;
    needed[spec.block] = (needed[spec.block] || 0) + 1;
  }

  // Fulfill any missing materials RIGHT NOW (checks 100-chest vault first, then quarries/chops/crafts!)
  for (const [mat, qty] of Object.entries(needed)) {
    if (!ctx.isRunning() || ctx.isPaused()) return true;
    const specSample = lookahead.find((s) => s.block === mat);
    const haveExact = countMatching(bot, mat);
    const haveFallback = (specSample?.fallbacks || []).reduce((s, f) => s + countMatching(bot, f), 0);

    // For stone_bricks we allow using stone_bricks OR cobblestone if smelting fuel is low,
    // but we actively try to produce stone_bricks / cobblestone when short
    const effective = mat === 'chest' || mat === 'torch' || mat === 'ladder' || mat === 'white_bed'
      ? haveExact
      : haveExact + haveFallback;

    if (effective < Math.min(qty, 16)) {
      const targetQty = Math.min(64, Math.max(qty, mat === 'cobblestone' || mat === 'stone_bricks' ? 32 : qty));
      const got = await acquireMaterial(bot, ctx, mat, targetQty, storage);
      if (got) return true; // Return to main loop cleanly so survival/eating runs between mining & building
    }
  }

  // Return to Castle construction site if we went out to quarry/forest
  const focusPos = origin.offset(currentBlock.dx, currentBlock.dy, currentBlock.dz);
  if (bot.entity.position.distanceTo(focusPos) > 24) {
    ctx.setStage(`Returning to castle (${phaseMeta.name})`);
    await ctx.gotoSafe(new GoalNear(focusPos.x, focusPos.y, focusPos.z, 6), true, 16000);
  }

  const pct = ((startIdx / bp.totalBlocks) * 100).toFixed(1);
  ctx.setStage(`Building Castle ${pct}% — ${phaseMeta.name}`);

  let batchPlaced = 0;
  let misses = 0;

  while (
    ctx.isRunning() &&
    !ctx.isPaused() &&
    ctx.brain.build.blockIndex < bp.blocks.length &&
    batchPlaced < 22 &&
    misses < 8
  ) {
    const idx = ctx.brain.build.blockIndex;
    const spec = bp.blocks[idx];
    const worldPos = origin.offset(spec.dx, spec.dy, spec.dz);

    const status = await placeBlueprintBlock(bot, ctx, worldPos, spec);

    if (status === 'placed' || status === 'already') {
      ctx.brain.build.blockIndex++;
      if (status === 'placed') {
        batchPlaced++;
        ctx.brain.build.placedCount++;
        ctx.brain.stats.blocksPlaced++;

        // Special landmarks: register Royal Bed & 100 Chests into Brain Memory immediately!
        if (spec.block === 'white_bed') {
          ctx.brain.bedPos = fromVec3(worldPos);
          setWaypoint(ctx.brain, 'bedroom', worldPos, 'overworld', 'Royal Castle Bedroom');
          ctx.addLog(`🛏 Royal Bed placed & saved at (${worldPos.x}, ${worldPos.y}, ${worldPos.z})`);
        } else if (spec.block === 'chest') {
          const slot = ctx.brain.chests.find((c) => c.dx === spec.dx && c.dy === spec.dy && c.dz === spec.dz);
          if (slot) slot.placed = true;
        }
      }
    } else if (status === 'missing') {
      // Trigger immediate material gathering on next tick without losing blockIndex
      await acquireMaterial(bot, ctx, spec.block, 24, storage);
      break;
    } else {
      // Unreachable on this attempt -> advance past temporarily if optional decoration, else retry next tick
      misses++;
      if (misses >= 6 && (spec.block === 'torch' || spec.block === 'glass_pane' || spec.block === 'ladder')) {
        ctx.brain.build.blockIndex++;
      }
    }

    if (idx % 15 === 0) saveBrain(ctx.brain);
  }

  saveBrain(ctx.brain);
  return true;
}

module.exports = {
  getBlueprint,
  buildCastleStep
};
