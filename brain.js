const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');

const BRAIN_FILE = path.join(__dirname, 'brain.json');
const BACKUP_FILE = path.join(__dirname, 'brain.json.bak');

const DEFAULT_BRAIN = {
  version: 3,
  spawn: null,                // { x, y, z }
  village: null,              // { x, y, z }
  discoveredVillages: [],     // [{ x, y, z, foundAt }]
  castleOrigin: null,         // { x, y, z } center of 37x37 castle at groundY
  castleBounds: null,         // { minX, maxX, minZ, maxZ, groundY }
  bedPos: null,               // { x, y, z } Royal Bedroom bed
  storageOrigin: null,        // { x, y, z } 100-chest vault center
  watchTowers: null,          // { NW, NE, SW, SE }
  quarry: null,               // { x, y, z } dedicated mining quarry outside castle
  forest: null,               // { x, y, z } dedicated lumber zone outside castle
  farmOrigin: null,           // { x, y, z } hydrated wheat farm
  farmBuilt: false,
  overworldPortal: null,      // { x, y, z }
  netherPortal: null,         // { x, y, z }
  portalBuilt: false,
  waypoints: {},              // { name: { x, y, z, dimension, note, savedAt } }
  breadcrumbs: [],            // [{ x, y, z, ts }] last 60 open-sky surface positions
  deathHistory: [],           // [{ x, y, z, dimension, ts }]
  oreVeins: [],               // [{ x, y, z, name, mined: false }]
  chests: [],                 // 100 dedicated single-item chest records
  terraform: {
    started: false,
    treesCleared: false,
    leveled: false,
    gapsFilled: false,
    done: false,
    colCursor: 0
  },
  build: {
    phase: 0,
    phaseName: 'Pending Site Selection',
    blockIndex: 0,
    placedCount: 0,
    totalBlocks: 0,
    done: false,
    startedAt: null,
    completedAt: null
  },
  spiral: {
    step: 0,
    x: 0,
    z: 0,
    dx: 1,
    dz: 0,
    segmentLength: 1,
    segmentPassed: 0
  },
  stats: {
    blocksPlaced: 0,
    blocksMined: 0,
    escapesCompleted: 0,
    itemsStored: 0,
    treesChopped: 0
  },
  lastNetherTrip: 0,
  lastMineTrip: 0
};

function deepMerge(defaults, loaded) {
  const result = { ...defaults, ...loaded };
  result.terraform = { ...defaults.terraform, ...(loaded.terraform || {}) };
  result.build = { ...defaults.build, ...(loaded.build || {}) };
  result.spiral = { ...defaults.spiral, ...(loaded.spiral || {}) };
  result.stats = { ...defaults.stats, ...(loaded.stats || {}) };
  result.waypoints = { ...(loaded.waypoints || {}) };
  result.chests = Array.isArray(loaded.chests) ? loaded.chests : [];
  result.breadcrumbs = Array.isArray(loaded.breadcrumbs) ? loaded.breadcrumbs : [];
  result.deathHistory = Array.isArray(loaded.deathHistory) ? loaded.deathHistory : [];
  result.oreVeins = Array.isArray(loaded.oreVeins) ? loaded.oreVeins : [];
  result.discoveredVillages = Array.isArray(loaded.discoveredVillages) ? loaded.discoveredVillages : [];
  return result;
}

function loadBrain() {
  for (const file of [BRAIN_FILE, BACKUP_FILE]) {
    try {
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        return deepMerge(DEFAULT_BRAIN, raw);
      }
    } catch (_) {}
  }
  return deepMerge(DEFAULT_BRAIN, {});
}

let lastSaveTs = 0;
function saveBrain(brain, force = false) {
  const now = Date.now();
  if (!force && now - lastSaveTs < 400) return;
  lastSaveTs = now;
  try {
    const tmp = `${BRAIN_FILE}.tmp`;
    const serialized = JSON.stringify(brain, null, 2);
    fs.writeFileSync(tmp, serialized);
    if (fs.existsSync(BRAIN_FILE)) {
      try { fs.copyFileSync(BRAIN_FILE, BACKUP_FILE); } catch (_) {}
    }
    fs.renameSync(tmp, BRAIN_FILE);
  } catch (_) {}
}

function toVec3(obj) {
  if (!obj || typeof obj.x !== 'number') return null;
  return new Vec3(Math.floor(obj.x), Math.floor(obj.y), Math.floor(obj.z));
}

function fromVec3(v) {
  if (!v) return null;
  return { x: Math.floor(v.x), y: Math.floor(v.y), z: Math.floor(v.z) };
}

function setWaypoint(brain, name, pos, dimension = 'overworld', note = '') {
  if (!pos) return;
  const key = String(name).toLowerCase().trim();
  brain.waypoints[key] = {
    x: Math.floor(pos.x),
    y: Math.floor(pos.y),
    z: Math.floor(pos.z),
    dimension,
    note,
    savedAt: Date.now()
  };
  saveBrain(brain, true);
}

function getWaypoint(brain, name) {
  if (!name) return null;
  const key = String(name).toLowerCase().trim();
  if (key === 'home' || key === 'castle') return brain.castleOrigin || brain.spawn;
  if (key === 'village') return brain.village;
  if (key === 'storage' || key === 'vault') return brain.storageOrigin || brain.castleOrigin;
  if (key === 'bed' || key === 'bedroom') return brain.bedPos || brain.castleOrigin;
  if (key === 'quarry') return brain.quarry;
  if (key === 'forest') return brain.forest;
  if (key === 'farm') return brain.farmOrigin;
  if (key === 'portal') return brain.overworldPortal;
  if (key === 'spawn') return brain.spawn;
  if (key === 'death' && brain.deathHistory.length > 0) {
    return brain.deathHistory[brain.deathHistory.length - 1];
  }
  if (key.startsWith('tower') && brain.watchTowers) {
    const idx = key.replace('tower', '').trim();
    const map = { '1': 'NW', '2': 'NE', '3': 'SW', '4': 'SE', nw: 'NW', ne: 'NE', sw: 'SW', se: 'SE' };
    return brain.watchTowers[map[idx] || 'NW'] || null;
  }
  return brain.waypoints[key] || null;
}

function recordBreadcrumb(brain, pos) {
  if (!pos) return;
  const pt = fromVec3(pos);
  const last = brain.breadcrumbs[brain.breadcrumbs.length - 1];
  if (last) {
    const distSq = (pt.x - last.x) ** 2 + (pt.y - last.y) ** 2 + (pt.z - last.z) ** 2;
    if (distSq < 36) return; // Only save every >= 6 blocks
  }
  brain.breadcrumbs.push({ ...pt, ts: Date.now() });
  if (brain.breadcrumbs.length > 60) brain.breadcrumbs.shift();
  saveBrain(brain);
}

function recordOreVein(brain, pos, name) {
  if (!pos || !name) return;
  const pt = fromVec3(pos);
  const exists = brain.oreVeins.some(
    (o) => !o.mined && Math.abs(o.x - pt.x) <= 2 && Math.abs(o.y - pt.y) <= 2 && Math.abs(o.z - pt.z) <= 2
  );
  if (exists) return;
  brain.oreVeins.push({ ...pt, name, mined: false, foundAt: Date.now() });
  if (brain.oreVeins.length > 150) brain.oreVeins.shift();
  saveBrain(brain);
}

function isInsideCastleFootprint(brain, pos, margin = 2) {
  if (!brain.castleBounds || !pos) return false;
  const b = brain.castleBounds;
  return (
    pos.x >= b.minX - margin &&
    pos.x <= b.maxX + margin &&
    pos.z >= b.minZ - margin &&
    pos.z <= b.maxZ + margin
  );
}

function isInsideVillage(brain, pos, radius = 26) {
  if (!brain.village || !pos) return false;
  const dx = pos.x - brain.village.x;
  const dz = pos.z - brain.village.z;
  return dx * dx + dz * dz <= radius * radius;
}

module.exports = {
  loadBrain,
  saveBrain,
  toVec3,
  fromVec3,
  setWaypoint,
  getWaypoint,
  recordBreadcrumb,
  recordOreVein,
  isInsideCastleFootprint,
  isInsideVillage
};
