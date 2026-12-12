const http = require('http');

let state = {
  username: 'MyBot',
  host: '',
  dimension: 'overworld',
  godMode: false,
  stage: 'Starting...',
  hp: null,
  food: null,
  xyz: 'loading...',
  hand: 'empty',
  village: 'Searching...',
  castle: 'Not selected',
  bedroom: 'Not built',
  quarry: 'Not set',
  portal: 'Not built',
  terraformDone: false,
  buildPct: 0,
  buildPhase: 'Pending',
  blocksPlaced: 0,
  totalBlocks: 0,
  vault: { total: 100, placed: 0, assigned: 0, totalItems: 0 },
  chestsPreview: [],
  waypoints: [],
  breadcrumbsCount: 0,
  escapesCompleted: 0,
  effects: [],
  slotsUsed: 0,
  inventory: [],
  logs: []
};

function updateHudState(next) {
  state = { ...state, ...next, updatedAt: Date.now() };
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Grand Castle Bot — Live HUD</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; padding:18px; background:#090d14; color:#e6edf3; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:13px; }
  .wrap { max-width:960px; margin:0 auto; display:grid; gap:12px; }
  .cols { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
  @media (max-width:740px) { .cols { grid-template-columns:1fr; } }
  .card { background:#101622; border:1px solid #1f2a3c; border-radius:8px; padding:14px; }
  .row { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; }
  .title { font-size:16px; font-weight:700; color:#f59e0b; }
  .label { font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:#94a3b8; margin-bottom:8px; font-weight:600; }
  .dim { color:#8b949e; }
  .green { color:#34d399; }
  .amber { color:#fbbf24; }
  .red { color:#f87171; }
  .blue { color:#60a5fa; }
  .bar-bg { width:100%; height:10px; background:#1e293b; border-radius:4px; overflow:hidden; margin-top:8px; }
  .bar-fill { height:100%; background:#f59e0b; transition:width .4s ease; }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:6px 14px; }
  .vault-grid { display:grid; grid-template-columns:repeat(20, 1fr); gap:3px; margin-top:8px; }
  .cell { aspect-ratio:1; border-radius:2px; background:#1e293b; border:1px solid #2a364a; }
  .cell.placed { background:#334155; border-color:#475569; }
  .cell.assigned { background:#d97706; border-color:#fbbf24; }
  .log { font-size:12px; line-height:1.55; color:#cbd5e1; max-height:220px; overflow:auto; }
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <div class="row">
      <div><span class="title" id="user">MyBot</span> <span class="dim" id="host"></span></div>
      <div>Stage: <span class="green" id="stage">...</span></div>
    </div>
    <div style="margin-top:8px" class="row">
      <div><span class="red">HP</span> <span id="hp">--</span>/20 &nbsp;·&nbsp; <span class="amber">Food</span> <span id="food">--</span>/20 &nbsp;·&nbsp; <span class="blue">XYZ</span> <span id="xyz">--</span></div>
      <div class="dim">Dim: <span id="dim">overworld</span> · Hand: <span id="hand">empty</span></div>
    </div>
  </div>

  <div class="card">
    <div class="row">
      <div class="label" style="margin:0">Grand Castle Construction</div>
      <div class="amber"><span id="bpct">0</span>% (<span id="bplaced">0</span>/<span id="btotal">0</span> blocks)</div>
    </div>
    <div style="margin-top:4px" class="dim">Phase: <span id="bphase" style="color:#e6edf3">Pending</span> · Plot Terraformed: <span id="tstatus">No</span></div>
    <div class="bar-bg"><div class="bar-fill" id="bbar" style="width:0%"></div></div>
  </div>

  <div class="cols">
    <div class="card">
      <div class="label">Spatial Memory &amp; Coordinates</div>
      <div class="grid2">
        <div>Village: <span class="dim" id="village">--</span></div>
        <div>Castle: <span class="dim" id="castle">--</span></div>
        <div>Bedroom: <span class="dim" id="bedroom">--</span></div>
        <div>Quarry: <span class="dim" id="quarry">--</span></div>
        <div>Portal: <span class="dim" id="portal">--</span></div>
        <div>Breadcrumbs: <span class="blue" id="crumbs">0</span></div>
        <div>Cave Escapes: <span class="green" id="escapes">0</span></div>
        <div>Waypoints: <span class="amber" id="wcount">0</span></div>
      </div>
    </div>

    <div class="card">
      <div class="label">100-Chest Single-Item Vault (<span id="vassigned">0</span>/100 Assigned · <span id="vplaced">0</span> Placed)</div>
      <div class="dim">Total stored items: <span class="amber" id="vitems">0</span></div>
      <div class="vault-grid" id="vgrid"></div>
    </div>
  </div>

  <div class="cols">
    <div class="card">
      <div class="label">Inventory (<span id="slots">0</span>/36 slots)</div>
      <div id="inv" class="grid2 dim">Empty</div>
    </div>

    <div class="card">
      <div class="label">Activity Log</div>
      <div id="logs" class="log"></div>
    </div>
  </div>
</div>
<script>
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function refresh() {
  try {
    const r = await fetch('/api/state');
    const d = await r.json();
    document.getElementById('user').textContent = d.username;
    document.getElementById('host').textContent = d.host;
    document.getElementById('stage').textContent = d.stage;
    document.getElementById('hp').textContent = d.hp ?? '--';
    document.getElementById('food').textContent = d.food ?? '--';
    document.getElementById('xyz').textContent = d.xyz;
    document.getElementById('dim').textContent = d.dimension || 'overworld';
    document.getElementById('hand').textContent = d.hand;
    document.getElementById('bpct').textContent = d.buildPct || 0;
    document.getElementById('bplaced').textContent = d.blocksPlaced || 0;
    document.getElementById('btotal').textContent = d.totalBlocks || 0;
    document.getElementById('bphase').textContent = d.buildPhase || 'Pending';
    document.getElementById('tstatus').textContent = d.terraformDone ? 'Yes' : 'In Progress';
    document.getElementById('bbar').style.width = (d.buildPct || 0) + '%';
    document.getElementById('village').textContent = d.village;
    document.getElementById('castle').textContent = d.castle;
    document.getElementById('bedroom').textContent = d.bedroom;
    document.getElementById('quarry').textContent = d.quarry;
    document.getElementById('portal').textContent = d.portal;
    document.getElementById('crumbs').textContent = d.breadcrumbsCount || 0;
    document.getElementById('escapes').textContent = d.escapesCompleted || 0;
    document.getElementById('wcount').textContent = (d.waypoints || []).length;
    document.getElementById('vassigned').textContent = d.vault?.assigned || 0;
    document.getElementById('vplaced').textContent = d.vault?.placed || 0;
    document.getElementById('vitems').textContent = d.vault?.totalItems || 0;

    const cells = (d.chestsPreview && d.chestsPreview.length === 100)
      ? d.chestsPreview
      : Array.from({ length: 100 }, (_, i) => ({ id: i + 1, placed: false, item: null, count: 0 }));
    document.getElementById('vgrid').innerHTML = cells.map((c) => {
      const cls = c.item ? 'cell assigned' : (c.placed ? 'cell placed' : 'cell');
      const tip = c.item ? ('#' + c.id + ': ' + c.item + ' x' + c.count) : ('#' + c.id + (c.placed ? ' (empty)' : ' (unplaced)'));
      return '<div class="' + cls + '" title="' + esc(tip) + '"></div>';
    }).join('');

    document.getElementById('slots').textContent = d.slotsUsed;
    document.getElementById('inv').innerHTML = d.inventory.length
      ? d.inventory.slice(0, 18).map(([n, c]) => '<div>' + esc(n) + ' <span class="dim">x' + c + '</span></div>').join('')
      : '<span class="dim">Empty</span>';
    document.getElementById('logs').innerHTML = (d.logs || []).slice().reverse().map((l) => '<div>' + esc(l) + '</div>').join('');
  } catch (_) {}
}
refresh();
setInterval(refresh, 2000);
</script>
</body>
</html>`;

let started = false;
function startHudServer(port = process.env.PORT || 3000) {
  if (started) return;
  started = true;
  http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }
    if (req.url === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
  }).listen(port, '0.0.0.0', () => {
    console.log(`[HUD] Grand Castle live dashboard listening on port ${port}`);
  });
}

module.exports = { startHudServer, updateHudState };
