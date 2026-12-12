const { Vec3 } = require('vec3');
const { goals: { GoalNear } } = require('mineflayer-pathfinder');
const { saveBrain, toVec3 } = require('./brain');
const { generateChestRegistry } = require('./blueprint');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Essential survival & construction kit kept on the bot during normal operation
const KEEP_MINIMUM = {
  cooked_beef: 16,
  cooked_porkchop: 16,
  cooked_mutton: 16,
  cooked_chicken: 16,
  bread: 20,
  baked_potato: 16,
  torch: 32,
  coal: 16,
  charcoal: 16,
  stick: 16,
  crafting_table: 1,
  furnace: 1,
  bucket: 1,
  water_bucket: 1,
  flint_and_steel: 1,
  shield: 1
};

const ALWAYS_KEEP_TOOLS = new Set([
  'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe',
  'wooden_sword', 'stone_sword', 'iron_sword', 'diamond_sword', 'netherite_sword',
  'wooden_axe', 'stone_axe', 'iron_axe', 'diamond_axe', 'netherite_axe',
  'wooden_shovel', 'stone_shovel', 'iron_shovel', 'diamond_shovel', 'netherite_shovel',
  'wooden_hoe', 'stone_hoe', 'iron_hoe', 'diamond_hoe', 'netherite_hoe'
]);

function ensureChestList(brain) {
  if (!brain.castleOrigin) return false;
  if (!Array.isArray(brain.chests) || brain.chests.length !== 100) {
    brain.chests = generateChestRegistry(brain.castleOrigin);
    saveBrain(brain, true);
  }
  return true;
}

/**
 * Helper to place a chest at its exact vault coordinate if it has not been placed yet.
 */
async function ensureChestPlaced(bot, ctx, slot) {
  const pos = toVec3(slot);
  const existing = bot.blockAt(pos);
  if (existing && existing.name === 'chest') {
    if (!slot.placed) {
      slot.placed = true;
      saveBrain(ctx.brain);
    }
    return existing;
  }

  // Need a chest item in inventory
  if (ctx.countItem('chest') === 0) {
    if (ctx.countSuffix('_planks') < 8 && ctx.countSuffix('_log') >= 2) {
      await ctx.craftPlanks(8);
    }
    if (ctx.countSuffix('_planks') >= 8) {
      const table = await ctx.ensureTableAndSticks(0);
      if (table) await ctx.craftItem('chest', 1, table);
    }
  }

  const chestItem = bot.inventory.items().find((i) => i.name === 'chest');
  if (!chestItem) return null;

  await ctx.gotoSafe(new GoalNear(pos.x, pos.y, pos.z, 3), true, 8000);
  const below = bot.blockAt(pos.offset(0, -1, 0));
  if (!below || below.boundingBox !== 'block') return null;

  try {
    // Hold shift when placing chest on top of another chest (level 2) so we don't open level 1
    if (below.name === 'chest') bot.setControlState('sneak', true);
    await bot.equip(chestItem, 'hand');
    await bot.placeBlock(below, new Vec3(0, 1, 0));
    await sleep(160);
  } catch (_) {
    return null;
  } finally {
    bot.setControlState('sneak', false);
  }

  const placed = bot.blockAt(pos);
  if (placed && placed.name === 'chest') {
    slot.placed = true;
    saveBrain(ctx.brain);
    return placed;
  }
  return null;
}

/**
 * 100-Chest Strict Single-Item Storage Organizer
 * Invariant: Each of the 100 vault chests ONLY EVER holds ONE single item type.
 */
async function depositInventoryToVault(bot, ctx, force = false) {
  if (!ensureChestList(ctx.brain)) return false;

  // Require at least some vault chests placed (or force command)
  const placedCount = ctx.brain.chests.filter((c) => c.placed).length;
  if (!force && placedCount === 0 && ctx.brain.build.phase < 3) return false;

  const invItems = bot.inventory.items();
  if (!force && invItems.length < 24) return false;

  // Group inventory by item name
  const grouped = new Map();
  for (const item of invItems) {
    if (ALWAYS_KEEP_TOOLS.has(item.name)) continue;
    grouped.set(item.name, (grouped.get(item.name) || 0) + item.count);
  }

  const toDeposit = [];
  for (const [name, total] of grouped.entries()) {
    const keepQty = KEEP_MINIMUM[name] || 0;
    const surplus = total - keepQty;
    if (surplus > 0) toDeposit.push({ name, qty: surplus });
  }
  if (toDeposit.length === 0) return false;

  ctx.setStage('Sorting items into 100-chest vault');
  const vaultCenter = toVec3(ctx.brain.storageOrigin || ctx.brain.castleOrigin);
  await ctx.gotoSafe(new GoalNear(vaultCenter.x, vaultCenter.y, vaultCenter.z, 4), true, 16000);

  let storedAny = false;

  for (const entry of toDeposit) {
    if (!ctx.isRunning() || ctx.isPaused()) break;

    // 1. Find existing non-full chest STRICTLY assigned to this exact item type
    let slot = ctx.brain.chests.find((c) => c.item === entry.name && !c.full);

    // 2. If none assigned yet (or existing chest is full), claim the next unassigned chest out of the 100!
    if (!slot) {
      slot = ctx.brain.chests.find((c) => c.placed && !c.item) ||
             ctx.brain.chests.find((c) => !c.item);
    }
    if (!slot) {
      ctx.addLog(`⚠ All 100 single-item chests are assigned! Could not assign ${entry.name}`);
      continue;
    }

    const chestBlock = await ensureChestPlaced(bot, ctx, slot);
    if (!chestBlock) continue;

    // Walk right up to the chest aisle
    await ctx.gotoSafe(new GoalNear(slot.x, slot.y, slot.z, 2), true, 8000);

    let win;
    try {
      win = await bot.openContainer(chestBlock);

      // STRICT SINGLE-ITEM AUDIT: verify chest contains ONLY entry.name or is empty!
      const contents = win.containerItems();
      const foreignItem = contents.find((ci) => ci.name !== entry.name);
      if (foreignItem) {
        // Sync brain record with reality and skip to avoid ever mixing two item types
        slot.item = foreignItem.name;
        slot.lastCount = contents.reduce((s, ci) => s + ci.count, 0);
        saveBrain(ctx.brain);
        win.close();
        continue;
      }

      const live = bot.inventory.items().find((i) => i.name === entry.name);
      if (!live) { win.close(); continue; }

      const amount = Math.min(live.count, entry.qty);
      await win.deposit(live.type, null, amount);

      // Update ledger
      slot.item = entry.name;
      const updatedItems = win.containerItems();
      slot.lastCount = updatedItems.reduce((s, ci) => s + ci.count, 0);
      slot.full = updatedItems.length >= 27 && updatedItems.every((ci) => ci.count >= ci.stackSize);
      ctx.brain.stats.itemsStored += amount;
      saveBrain(ctx.brain);

      ctx.addLog(`📦 Chest #${slot.id} [${slot.wing} A${slot.aisle}B${slot.bay}L${slot.level}]: +${amount} ${entry.name} (total ${slot.lastCount})`);
      storedAny = true;
    } catch (err) {
      ctx.addLog(`⚠ Vault chest #${slot.id} skip: ${err.message}`);
    } finally {
      try { if (win) win.close(); } catch (_) {}
    }
  }

  return storedAny;
}

/**
 * Smart Material Withdrawal from the 100-Chest Vault
 * Lets the Castle Builder pull cobblestone, stone_bricks, planks, torches, etc. straight from storage!
 */
async function withdrawItem(bot, ctx, itemName, qty = 32) {
  if (!ensureChestList(ctx.brain)) return false;

  const matchingSlots = ctx.brain.chests.filter((c) => {
    if (!c.placed || !c.item || c.lastCount <= 0) return false;
    if (itemName.startsWith('*')) return c.item.endsWith(itemName.slice(1));
    return c.item === itemName;
  });

  if (matchingSlots.length === 0) return false;

  let remaining = qty;
  for (const slot of matchingSlots) {
    if (remaining <= 0 || !ctx.isRunning() || ctx.isPaused()) break;
    await ctx.gotoSafe(new GoalNear(slot.x, slot.y, slot.z, 2), true, 10000);
    const chestBlock = bot.blockAt(toVec3(slot));
    if (!chestBlock || chestBlock.name !== 'chest') continue;

    let win;
    try {
      win = await bot.openContainer(chestBlock);
      const found = win.containerItems().find((i) =>
        itemName.startsWith('*') ? i.name.endsWith(itemName.slice(1)) : i.name === itemName
      );
      if (found) {
        const take = Math.min(remaining, found.count);
        await win.withdraw(found.type, null, take);
        remaining -= take;
        const left = win.containerItems().reduce((s, ci) => s + ci.count, 0);
        slot.lastCount = left;
        slot.full = false;
        saveBrain(ctx.brain);
        ctx.addLog(`📤 Withdrew ${found.name} x${take} from Vault Chest #${slot.id}`);
      } else {
        slot.lastCount = 0;
        saveBrain(ctx.brain);
      }
    } catch (_) {
    } finally {
      try { if (win) win.close(); } catch (_) {}
    }
  }

  return remaining < qty;
}

function getVaultSummary(brain) {
  const chests = Array.isArray(brain.chests) ? brain.chests : [];
  const placed = chests.filter((c) => c.placed).length;
  const assigned = chests.filter((c) => c.item).length;
  const totalItems = chests.reduce((s, c) => s + (c.lastCount || 0), 0);
  return { total: 100, placed, assigned, totalItems };
}

module.exports = {
  ensureChestList,
  depositInventoryToVault,
  withdrawItem,
  getVaultSummary
};
