const mineflayer = require('mineflayer');
const { Vec3 } = require('vec3');
const {
  pathfinder,
  Movements,
  goals: { GoalNear, GoalXZ }
} = require('mineflayer-pathfinder');

const { startHudServer, updateHudState } = require('./hud');
const {
  loadBrain,
  saveBrain,
  toVec3,
  fromVec3,
  setWaypoint,
  getWaypoint,
  recordBreadcrumb
} = require('./brain');
const escapeEngine = require('./escape');
const terraform = require('./terraform');
const builder = require('./builder');
const storage = require('./storage');
const materials = require('./materials');
const survival = require('./survival');

const host = process.env.MC_HOST || process.argv[2] || 'cuddleneed.aternos.me';
const port = parseInt(process.env.MC_PORT || process.argv[3], 10) || 48623;
const username = process.env.MC_USERNAME || process.argv[4] || 'MyPatrick';
const version = process.env.MC_VERSION || process.argv[5] || '26.1';
const reconnectMs = parseInt(process.env.RECONNECT_MS, 10) || 20000;
const COMBAT_RANGE = parseFloat(process.env.COMBAT_RANGE) || 4;
const isCloud = !process.stdout.isTTY || !!process.env.RAILWAY_ENVIRONMENT || !!process.env.PORT;

if (isCloud) startHudServer();

const HOSTILES = new Set([
  'zombie', 'zombie_villager', 'husk', 'drowned', 'skeleton', 'stray',
  'bogged', 'creeper', 'spider', 'cave_spider', 'witch', 'pillager',
  'vindicator', 'slime', 'phantom', 'enderman', 'blaze', 'ghast',
  'wither_skeleton', 'magma_cube', 'hoglin', 'piglin_brute', 'breeze'
]);
const COOKED_FOOD = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'bread', 'baked_potato', 'golden_carrot', 'apple'];
const RAW_MEAT = ['beef', 'porkchop', 'mutton', 'chicken'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let latestBrain = null;

process.on('SIGINT', () => {
  if (latestBrain) saveBrain(latestBrain, true);
  if (!isCloud) process.stdout.write('\x1b[?25h\nStopped Grand Castle Bot.\n');
  process.exit(0);
});
process.on('SIGTERM', () => {
  if (latestBrain) saveBrain(latestBrain, true);
  console.log('Received SIGTERM, saved brain.json and shutting down cleanly...');
  process.exit(0);
});

function createBot() {
  const brain = loadBrain();
  latestBrain = brain;
  const plainLogs = [];

  const addLog = (msg) => {
    const t = new Date().toTimeString().slice(0, 8);
    const line = `[${t}] ${msg}`;
    plainLogs.push(line);
    if (plainLogs.length > 24) plainLogs.shift();
    console.log(line);
  };

  addLog(`Connecting to ${host}:${port} as "${username}" (version: ${version})...`);

  const bot = mineflayer.createBot({
    host, port, username, version,
    auth: 'offline',
    hideErrors: false
  });

  bot.loadPlugin(pathfinder);

  // Minecraft 26.x tick_end protocol compatibility fix
  const origWrite = bot._client.write.bind(bot._client);
  bot._client.write = (name, packet) => {
    const res = origWrite(name, packet);
    if (name === 'position' || name === 'position_look' || name === 'look' || name === 'flying') {
      try { origWrite('tick_end', {}); } catch (_) {}
    }
    return res;
  };

  let running = true;
  let paused = false;
  let stage = 'Connecting...';
  let digMovements = null;
  let safeMovements = null;
  let hudTimer = null;

  const ignoredDrops = new Map();
  const failedBlocks = new Map();
  const activeEffects = new Map();

  // Anti-stuck watchdog state
  let lastWatchPos = null;
  let stuckTicks = 0;

  const isFailedBlock = (pos) => {
    if (!pos) return false;
    const until = failedBlocks.get(pos.toString());
    if (!until) return false;
    if (Date.now() > until) { failedBlocks.delete(pos.toString()); return false; }
    return true;
  };
  const markFailedBlock = (pos, ms = 45000) => {
    if (pos) failedBlocks.set(pos.toString(), Date.now() + ms);
  };

  const isDroppedItem = (e) => e && e.position && ((e.name || '').toLowerCase() === 'item' || e.displayName === 'Item');
  const getDroppedItemName = (e) => {
    try { return typeof e.getDroppedItem === 'function' ? e.getDroppedItem()?.name || null : null; }
    catch (_) { return null; }
  };

  bot.on('playerCollect', (collector, collected) => {
    if (bot.entity && collector && collector.id === bot.entity.id) {
      const name = getDroppedItemName(collected);
      if (name) addLog(`📦 Collected ${name}`);
    }
  });

  const effectName = (id) => bot.registry?.effects?.[id]?.displayName || bot.registry?.effects?.[id]?.name || `Effect #${id}`;
  const formatDuration = (eff) => {
    if (eff.duration < 0 || eff.duration >= 1000000) return '∞';
    const rem = Math.max(0, eff.duration - Math.floor((Date.now() - eff.updatedAt) / 50));
    const secs = Math.ceil(rem / 20);
    return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  };

  function syncEffects() {
    if (bot.entity?.effects) {
      for (const eff of Object.values(bot.entity.effects)) {
        if (!activeEffects.has(eff.id)) activeEffects.set(eff.id, { ...eff, updatedAt: Date.now() });
      }
    }
    for (const [id, eff] of activeEffects.entries()) {
      if (eff.duration >= 0 && eff.duration < 1000000) {
        if (eff.duration - Math.floor((Date.now() - eff.updatedAt) / 50) <= 0) activeEffects.delete(id);
      }
    }
  }

  function hasGodMode() {
    syncEffects();
    for (const eff of activeEffects.values()) {
      const n = effectName(eff.id).toLowerCase();
      if ((n.includes('resist') && eff.amplifier >= 4) || (n.includes('strength') && eff.amplifier >= 10)) return true;
    }
    return false;
  }

  bot.on('entityEffect', (entity, effect) => {
    if (bot.entity && entity.id === bot.entity.id) {
      activeEffects.set(effect.id, { ...effect, updatedAt: Date.now() });
    }
  });
  bot.on('entityEffectEnd', (entity, effect) => {
    if (bot.entity && entity.id === bot.entity.id) activeEffects.delete(effect.id);
  });

  bot.on('death', () => {
    activeEffects.clear();
    if (bot.entity?.position) {
      const dp = {
        ...fromVec3(bot.entity.position),
        dimension: (bot.game?.dimension || 'overworld').replace('minecraft:', ''),
        ts: Date.now()
      };
      brain.deathHistory.push(dp);
      if (brain.deathHistory.length > 15) brain.deathHistory.shift();
      saveBrain(brain, true);
      addLog(`💀 Died at (${dp.x}, ${dp.y}, ${dp.z}) — coordinates saved to brain!`);
    } else {
      addLog('💀 Bot died — respawning');
    }
  });

  const countItem = (name) => bot.inventory.items().filter((i) => i.name === name).reduce((s, i) => s + i.count, 0);
  const countSuffix = (suffix) => bot.inventory.items().filter((i) => i.name.endsWith(suffix)).reduce((s, i) => s + i.count, 0);
  const hasAny = (names) => names.some((n) => countItem(n) > 0);

  function getNearestHostile(maxDist = COMBAT_RANGE) {
    return bot.nearestEntity((e) =>
      e && e.position && bot.entity &&
      e.position.distanceTo(bot.entity.position) <= maxDist &&
      HOSTILES.has((e.name || '').toLowerCase())
    );
  }

  async function equipBest(names) {
    for (const name of names) {
      const item = bot.inventory.items().find((i) => i.name === name);
      if (item) {
        try { await bot.equip(item, 'hand'); return item; } catch (_) {}
      }
    }
    return null;
  }

  async function gotoSafe(goal, allowDig = false, timeoutMs = 15000, abortOnCloseMob = true) {
    bot.pathfinder.setMovements(allowDig ? digMovements : safeMovements);
    let aborted = false;
    const watcher = abortOnCloseMob
      ? setInterval(() => {
          if (getNearestHostile(COMBAT_RANGE)) { aborted = true; bot.pathfinder.setGoal(null); }
        }, 300)
      : null;
    const timer = setTimeout(() => bot.pathfinder.setGoal(null), timeoutMs);
    try {
      await bot.pathfinder.goto(goal);
      return !aborted;
    } catch (_) {
      return false;
    } finally {
      if (watcher) clearInterval(watcher);
      clearTimeout(timer);
    }
  }

  async function collectNearbyDrops(centerPos = null, radius = 6) {
    if (!bot.entity) return 0;
    const origin = centerPos || bot.entity.position;
    let claimed = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (!running || paused) break;
      const drops = Object.values(bot.entities)
        .filter((e) => isDroppedItem(e) && !ignoredDrops.has(e.id) && e.position.distanceTo(origin) <= radius)
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
      if (!drops.length) break;
      const d = drops[0];
      await gotoSafe(new GoalNear(d.position.x, d.position.y, d.position.z, 0), false, 3000);
      await sleep(180);
      if (!bot.entities[d.id]) claimed++;
      else ignoredDrops.set(d.id, Date.now() + 15000);
    }
    return claimed;
  }

  async function autoEat() {
    if (bot.food >= 16) return false;
    const food = await equipBest(bot.food <= 10 ? [...COOKED_FOOD, ...RAW_MEAT] : COOKED_FOOD);
    if (!food) return false;
    stage = `Eating ${food.name}`;
    try { bot.pathfinder.setGoal(null); await bot.consume(); return true; }
    catch (_) { return false; }
  }

  async function handleDanger() {
    const god = hasGodMode();
    const threat = getNearestHostile(COMBAT_RANGE + 1.5);
    if (!threat) return false;

    const isCreeper = (threat.name || '').toLowerCase() === 'creeper';
    if (isCreeper && !god) {
      stage = 'Evading creeper blast';
      addLog('💥 Creeper spotted — retreating safely!');
      const away = bot.entity.position.minus(threat.position).normalize().scaled(10);
      const safeTarget = bot.entity.position.plus(away);
      await gotoSafe(new GoalXZ(Math.floor(safeTarget.x), Math.floor(safeTarget.z)), false, 3500, false);
      return true;
    }

    const canFight = god || (hasAny(['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'iron_axe', 'diamond_axe']) && bot.health >= 11);
    if (canFight) {
      stage = `Combat: ${threat.name}`;
      addLog(`⚔️ Engaging ${threat.name}`);
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
      await equipBest(['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'diamond_axe', 'iron_axe']);
      const start = Date.now();
      let lastHit = 0;
      while (running && !paused && Date.now() - start < 5500 && threat.isValid && bot.entities[threat.id]) {
        if (!god && bot.health < 9) break;
        const dist = bot.entity.position.distanceTo(threat.position);
        if (dist > COMBAT_RANGE + 2) break;
        if (dist <= 3.6 && Date.now() - lastHit > 580) {
          try {
            await bot.lookAt(threat.position.offset(0, (threat.height || 1.5) * 0.65, 0), true);
            bot.attack(threat);
            lastHit = Date.now();
          } catch (_) {}
        }
        await sleep(140);
      }
      return true;
    } else if (!god && bot.health < 11 && brain.castleOrigin) {
      stage = 'Retreating to Castle safety';
      const home = toVec3(brain.castleOrigin);
      await gotoSafe(new GoalNear(home.x, home.y, home.z, 3), true, 8000, false);
      return true;
    }
    return false;
  }

  async function craftPlanks(needed) {
    let guard = 0;
    while (countSuffix('_planks') < needed && guard++ < 32) {
      const log = bot.inventory.items().find((i) => i.name.endsWith('_log'));
      if (!log) return false;
      const plankName = log.name.replace(/^stripped_/, '').replace('_log', '_planks');
      const plankItem = bot.registry.itemsByName[plankName];
      if (!plankItem) return false;
      const recipe = bot.recipesFor(plankItem.id, null, 1, null)[0];
      if (!recipe) return false;
      try { await bot.craft(recipe, 1, null); } catch (_) { return false; }
    }
    return countSuffix('_planks') >= needed;
  }

  async function craftItem(itemName, count = 1, table = null) {
    const item = bot.registry.itemsByName[itemName];
    if (!item) return false;
    const recipe = bot.recipesFor(item.id, null, 1, table)[0];
    if (!recipe) return false;
    try {
      await bot.craft(recipe, count, table);
      addLog(`🛠️ Crafted ${itemName} x${count}`);
      return true;
    } catch (_) { return false; }
  }

  async function placeNearby(blockName) {
    const existing = bot.findBlock({ matching: (b) => b.name === blockName, maxDistance: 24 });
    if (existing) {
      await gotoSafe(new GoalNear(existing.position.x, existing.position.y, existing.position.z, 3), true, 8000);
      return existing;
    }
    const item = bot.inventory.items().find((i) => i.name === blockName);
    if (!item) return null;
    const p = bot.entity.position.floored();
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (dx === 0 && dz === 0) continue;
        const ground = bot.blockAt(p.offset(dx, -1, dz));
        const above = bot.blockAt(p.offset(dx, 0, dz));
        if (ground && ground.boundingBox === 'block' && above && above.name === 'air') {
          try {
            await bot.equip(item, 'hand');
            await bot.placeBlock(ground, new Vec3(0, 1, 0));
            await sleep(220);
            return bot.blockAt(above.position);
          } catch (_) {}
        }
      }
    }
    return null;
  }

  async function ensureTableAndSticks(minSticks = 4) {
    if (countItem('stick') < minSticks) {
      await craftPlanks(2);
      await craftItem('stick', 1, null);
    }
    const hasTable = bot.findBlock({ matching: (b) => b.name === 'crafting_table', maxDistance: 24 });
    if (!hasTable && countItem('crafting_table') === 0) {
      await craftPlanks(4);
      await craftItem('crafting_table', 1, null);
    }
    return placeNearby('crafting_table');
  }

  async function mineBlockAt(pos, label, tools, allowDigPath = true, requireTool = false) {
    if (!pos) return false;
    const targetPos = pos.clone ? pos.clone() : new Vec3(pos.x, pos.y, pos.z);
    if (isFailedBlock(targetPos)) return false;
    const preCheck = bot.blockAt(targetPos);
    if (!preCheck || preCheck.name === 'air' || preCheck.name === 'cave_air' || preCheck.name === 'bedrock') return false;
    stage = `Mining ${label}`;
    const reached = await gotoSafe(new GoalNear(targetPos.x, targetPos.y, targetPos.z, 2), allowDigPath, 14000);
    if (!reached) { markFailedBlock(targetPos, 45000); return false; }
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    const target = bot.blockAt(targetPos);
    if (!target || target.name === 'air' || target.name === 'cave_air' || target.name === 'bedrock') return false;
    const equipped = await equipBest(tools);
    if (requireTool && !equipped) return false;
    try {
      await bot.lookAt(targetPos.offset(0.5, 0.5, 0.5), true);
      await bot.dig(target);
      await sleep(260);
      await collectNearbyDrops(targetPos, 5);
      return true;
    } catch (_) {
      markFailedBlock(targetPos, 45000);
      return false;
    }
  }

  async function mineBlock(matchFn, label, tools, allowDigPath = true, maxDist = 42, requireTool = false) {
    if (matchFn && typeof matchFn === 'object' && typeof matchFn.x === 'number') {
      return mineBlockAt(matchFn, label, tools, allowDigPath, requireTool);
    }
    const foundPos = bot.findBlocks({ matching: matchFn, maxDistance: maxDist, count: 25 })
      .find((p) => !isFailedBlock(p));
    if (!foundPos) return false;
    return mineBlockAt(foundPos, label, tools, allowDigPath, requireTool);
  }

  async function smeltItems(inputName, maxCount = 8) {
    const input = bot.inventory.items().find((i) => i.name === inputName);
    if (!input) return false;
    const furnaceBlock = await placeNearby('furnace');
    if (!furnaceBlock) return false;
    const fuel = bot.inventory.items().find((i) =>
      i.name === 'coal' || i.name === 'charcoal' || i.name.endsWith('_planks') || i.name.endsWith('_log')
    );
    if (!fuel) return false;
    stage = `Smelting ${inputName}`;
    addLog(`🔥 Smelting ${inputName} x${Math.min(input.count, maxCount)}`);
    const toSmelt = Math.min(input.count, maxCount);
    let furnace;
    try {
      furnace = await bot.openFurnace(furnaceBlock);
      const fuelQty = Math.min(fuel.count, (fuel.name === 'coal' || fuel.name === 'charcoal') ? Math.ceil(toSmelt / 8) + 1 : Math.min(8, fuel.count));
      await furnace.putFuel(fuel.type, null, fuelQty);
      await furnace.putInput(input.type, null, toSmelt);
      const start = Date.now();
      while (running && !paused && Date.now() - start < toSmelt * 11200 + 4000) {
        const out = furnace.outputItem();
        if (out && out.count >= toSmelt) { await furnace.takeOutput(); break; }
        await sleep(1400);
      }
      if (furnace.outputItem()) await furnace.takeOutput();
      return true;
    } catch (_) { return false; }
    finally { try { if (furnace) furnace.close(); } catch (_) {} }
  }

  async function wander(radius = 45) {
    stage = 'Exploring terrain';
    const p = bot.entity.position;
    const tx = Math.floor(p.x + (Math.random() - 0.5) * radius * 2);
    const tz = Math.floor(p.z + (Math.random() - 0.5) * radius * 2);
    await gotoSafe(new GoalXZ(tx, tz), true, 12000);
  }

  async function trySleepAtNight() {
    if (!brain.bedPos || bot.game.dimension !== 'minecraft:overworld') return false;
    if (bot.time.timeOfDay < 12541 || bot.time.timeOfDay > 23458) return false;
    const bp = toVec3(brain.bedPos);
    stage = 'Returning to Royal Bedroom to sleep';
    await gotoSafe(new GoalNear(bp.x, bp.y, bp.z, 2), true, 16000);
    const bed = bot.blockAt(bp);
    if (bed && bed.name.endsWith('_bed')) {
      try {
        await bot.sleep(bed);
        addLog('🛏 Sleeping in Castle Royal Bedroom');
        await sleep(5000);
        return true;
      } catch (_) {}
    }
    return false;
  }

  const ctx = {
    brain,
    addLog,
    setStage: (s) => { stage = s; },
    isRunning: () => running,
    isPaused: () => paused,
    countItem,
    countSuffix,
    hasAny,
    equipBest,
    gotoSafe,
    collectNearbyDrops,
    craftPlanks,
    craftItem,
    ensureTableAndSticks,
    mineBlock,
    mineBlockAt,
    isFailedBlock,
    smeltItems,
    wander
  };

  async function masterBrainStep() {
    // Record surface breadcrumb when safely outdoors under open sky
    if (bot.game.dimension === 'minecraft:overworld' && bot.entity.position.y >= 60 && escapeEngine.hasOpenSky(bot)) {
      recordBreadcrumb(brain, bot.entity.position);
    }

    // Anti-stuck watchdog: if trapped in same 1.5 block zone for 18 consecutive loops, force escape
    if (lastWatchPos && bot.entity.position.distanceTo(lastWatchPos) < 1.2) {
      stuckTicks++;
      if (stuckTicks >= 18) {
        stuckTicks = 0;
        addLog('🧭 Watchdog detected stagnation — triggering unstuck escape');
        await escapeEngine.escapeIfTrapped(bot, ctx, true);
        return;
      }
    } else {
      lastWatchPos = bot.entity.position.clone();
      stuckTicks = 0;
    }

    // Priority 0: Survival (eat, combat, immediate suffocation/lava/cave escape)
    if (await autoEat()) return;
    if (await handleDanger()) return;
    if (bot.game.dimension === 'minecraft:the_nether') {
      await survival.netherExpedition(bot, ctx);
      return;
    }
    if (await escapeEngine.escapeIfTrapped(bot, ctx, false)) return;
    if (await trySleepAtNight()) return;

    // Priority 1: Core stone/iron toolkit bootstrap
    const hasStonePick = hasAny(['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']);
    if (!hasStonePick) {
      await materials.ensureBasicTools(bot, ctx, true, true, true);
      if (!hasAny(['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe']) && countItem('cobblestone') < 13) {
        await materials.gatherStoneAtQuarry(bot, ctx, 16);
        return;
      }
      const table = await ensureTableAndSticks(6);
      if (table) {
        await craftItem('stone_pickaxe', 1, table);
        await craftItem('stone_axe', 1, table);
        await craftItem('stone_shovel', 1, table);
        await craftItem('stone_sword', 1, table);
        if (countItem('furnace') === 0 && countItem('cobblestone') >= 8) await craftItem('furnace', 1, table);
      }
      return;
    }

    // Smelt raw ores & meat
    if (countItem('raw_iron') >= 3) { await smeltItems('raw_iron', Math.min(8, countItem('raw_iron'))); return; }
    if (countItem('raw_gold') >= 3) { await smeltItems('raw_gold', Math.min(8, countItem('raw_gold'))); return; }
    const rawMeat = RAW_MEAT.find((m) => countItem(m) >= 2);
    if (rawMeat) { await smeltItems(rawMeat, Math.min(8, countItem(rawMeat))); return; }

    // Priority 2: Find Village via expanding Archimedean spiral
    if (!brain.village) {
      await terraform.findVillage(bot, ctx);
      return;
    }

    // Priority 3: Pick huge 41x41 plain plot & terraform (chop trees, level hills, fill gaps)
    if (!brain.terraform.done) {
      await terraform.terraformCastlePlot(bot, ctx);
      return;
    }

    // Priority 4: Deposit surplus into 100-Chest Strict Single-Item Vault when inventory fills up
    if (await storage.depositInventoryToVault(bot, ctx, false)) return;

    // Priority 5: Autonomous Grand Castle Construction (with Just-In-Time Material Gathering!)
    if (!brain.build.done) {
      await builder.buildCastleStep(bot, ctx);
      return;
    }

    // Priority 6: Post-Castle Empire Operations (Farm, Ore Memory Mining, Gear Upgrades, Nether)
    if (await survival.manageWheatFarm(bot, ctx)) return;
    if (await survival.upgradeGearAndMine(bot, ctx)) return;
    if (await survival.netherExpedition(bot, ctx)) return;

    // Default: stock the 100-chest vault by quarrying ores/stone & chopping timber
    await materials.gatherStoneAtQuarry(bot, ctx, 64);
    await storage.depositInventoryToVault(bot, ctx, true);
  }

  async function aiLoop() {
    while (running) {
      try {
        if (!paused && bot.entity) await masterBrainStep();
      } catch (err) {
        addLog(`⚠ AI error: ${err.message}`);
      }
      await sleep(650);
    }
  }

  hudTimer = setInterval(() => {
    syncEffects();
    const p = bot.entity?.position;
    const items = bot.inventory ? bot.inventory.items() : [];
    const grouped = new Map();
    for (const i of items) grouped.set(i.name, (grouped.get(i.name) || 0) + i.count);
    const fmt = (o) => o ? `${o.x}, ${o.y}, ${o.z}` : 'Not set';
    const vault = storage.getVaultSummary(brain);
    const bp = builder.getBlueprint();
    const buildPct = bp.totalBlocks > 0
      ? Math.min(100, Number(((brain.build.blockIndex / bp.totalBlocks) * 100).toFixed(1)))
      : 0;

    updateHudState({
      username: bot.username || username,
      host: `${host}:${port}`,
      dimension: (bot.game?.dimension || 'overworld').replace('minecraft:', ''),
      godMode: hasGodMode(),
      stage: paused ? 'PAUSED' : stage,
      hp: bot.health != null ? Math.round(bot.health) : null,
      food: bot.food != null ? Math.round(bot.food) : null,
      xyz: p ? `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}` : 'loading...',
      hand: bot.heldItem ? `${bot.heldItem.name} x${bot.heldItem.count}` : 'empty',
      village: fmt(brain.village),
      castle: fmt(brain.castleOrigin),
      bedroom: fmt(brain.bedPos),
      quarry: fmt(brain.quarry),
      portal: brain.portalBuilt ? fmt(brain.overworldPortal) : 'Not built',
      terraformDone: brain.terraform.done,
      buildPct,
      buildPhase: brain.build.phaseName,
      blocksPlaced: brain.build.blockIndex,
      totalBlocks: bp.totalBlocks,
      vault,
      chestsPreview: (brain.chests || []).map((c) => ({
        id: c.id,
        placed: c.placed,
        item: c.item,
        count: c.lastCount
      })),
      waypoints: Object.keys(brain.waypoints || {}),
      breadcrumbsCount: (brain.breadcrumbs || []).length,
      escapesCompleted: brain.stats?.escapesCompleted || 0,
      effects: [...activeEffects.values()].map((e) => ({ name: effectName(e.id), level: e.amplifier + 1, duration: formatDuration(e) })),
      slotsUsed: items.length,
      inventory: [...grouped.entries()].sort((a, b) => b[1] - a[1]),
      logs: plainLogs.slice()
    });
  }, 1000);

  bot.once('spawn', () => {
    stage = 'Spawned';
    if (!brain.spawn && bot.entity?.position) {
      brain.spawn = fromVec3(bot.entity.position);
      setWaypoint(brain, 'spawn', brain.spawn, 'overworld', 'Initial world spawn');
    }
    addLog('✔ Spawned! Grand Castle Ultra-Intelligence Brain active.');

    safeMovements = new Movements(bot);
    safeMovements.canDig = false;
    safeMovements.allow1by1towers = false;

    digMovements = new Movements(bot);
    digMovements.canDig = true;
    digMovements.allow1by1towers = true;
    digMovements.dontCreateFlow = true;
    digMovements.dontMineUnderFallingBlock = true;
    digMovements.maxDropDown = 3;

    bot.pathfinder.setMovements(safeMovements);
    aiLoop();
  });

  bot.on('chat', async (user, msg) => {
    if (user === bot.username) return;
    addLog(`<${user}> ${msg}`);
    const raw = msg.trim();
    const parts = raw.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg = parts.slice(1).join(' ').trim();

    if (cmd === '!pause') {
      paused = true;
      bot.pathfinder.setGoal(null);
      bot.chat('Paused autonomous brain.');
    } else if (cmd === '!resume') {
      paused = false;
      bot.chat('Resumed Grand Castle autonomous brain!');
    } else if (cmd === '!escape') {
      bot.chat('Executing cave/surface escape protocol...');
      await escapeEngine.escapeIfTrapped(bot, ctx, true);
    } else if (cmd === '!store' || cmd === '!vault') {
      await storage.depositInventoryToVault(bot, ctx, true);
      const v = storage.getVaultSummary(brain);
      bot.chat(`100-Chest Vault: ${v.placed}/100 placed, ${v.assigned} item types assigned, ${v.totalItems} items stored.`);
    } else if (cmd === '!save' && arg) {
      const pos = fromVec3(bot.entity.position);
      setWaypoint(brain, arg, pos, (bot.game?.dimension || 'overworld').replace('minecraft:', ''), `Saved by ${user}`);
      bot.chat(`Saved waypoint "${arg}" at (${pos.x}, ${pos.y}, ${pos.z}).`);
    } else if (cmd === '!waypoints') {
      const names = ['castle', 'village', 'storage', 'bedroom', 'quarry', 'farm', 'tower1..4', ...Object.keys(brain.waypoints)];
      bot.chat(`Known locations: ${[...new Set(names)].join(', ')}`);
    } else if (cmd === '!goto' || cmd === '!home' || cmd === '!castle' || cmd === '!village' || cmd === '!death') {
      const key = cmd === '!goto' ? arg : cmd.slice(1);
      const target = getWaypoint(brain, key);
      if (!target) return bot.chat(`Unknown location "${key}". Try !waypoints`);
      bot.chat(`Navigating to ${key} (${target.x}, ${target.y}, ${target.z})...`);
      await gotoSafe(new GoalNear(target.x, target.y, target.z, 2), true, 30000);
    } else if (cmd === '!status') {
      const bp = builder.getBlueprint();
      const pct = ((brain.build.blockIndex / bp.totalBlocks) * 100).toFixed(1);
      const v = storage.getVaultSummary(brain);
      bot.chat(`Stage: ${stage} | Castle: ${pct}% (${brain.build.phaseName}) | Vault: ${v.assigned}/100 items | Escapes: ${brain.stats.escapesCompleted}`);
    } else if (cmd === '!come') {
      const target = bot.players[user]?.entity;
      if (!target) return bot.chat('Too far to see you.');
      paused = true;
      bot.chat('Coming! Type !resume when ready.');
      bot.pathfinder.setMovements(safeMovements);
      bot.pathfinder.setGoal(new GoalNear(target.position.x, target.position.y, target.position.z, 2));
    }
  });

  bot.on('kicked', (reason) => addLog(`❌ Kicked: ${JSON.stringify(reason)}`));
  bot.on('error', (err) => addLog(`⚠ Error: ${err.code || err.message}`));
  bot.on('end', (reason) => {
    running = false;
    if (hudTimer) clearInterval(hudTimer);
    saveBrain(brain, true);
    stage = `Disconnected (${reason})`;
    addLog(`🔌 Reconnecting in ${Math.round(reconnectMs / 1000)}s...`);
    setTimeout(createBot, reconnectMs);
  });
}

createBot();
