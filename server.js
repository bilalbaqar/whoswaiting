const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { home, dataDir, stateDir, readJson, claudeSessions, trackTurns, hookSessions, silentAgyPids, silentAgySession, openWorkspaces, locate } = require('./lib');

const PORT = Number(process.env.PORT) || 4747;
const claudeDir = path.join(home, '.claude', 'sessions');
const storageFile = path.join(process.env.APPDATA || '', 'Code', 'User', 'globalStorage', 'storage.json');
const codeExe = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe');
const dismissedFile = path.join(dataDir, 'dismissed.json');

let running = new Map();
let sessions = [];
let payload = '[]';
let dismissed = readJson(dismissedFile) || {}; // key -> the "since" that was dismissed
const clients = new Set();
const turns = new Map();
const silent = new Map(); // pid -> row, or null while being looked up

function refreshProcesses() {
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8e6 }, (err, out) => {
      if (!err) {
        running = new Map([...out.matchAll(/^"([^"]+)","(\d+)"/gm)].map((m) => [Number(m[2]), m[1].toLowerCase()]));
      }
      resolve();
    });
  });
}

function silentSessions() {
  const pids = silentAgyPids(stateDir, running);
  for (const pid of silent.keys()) if (!pids.includes(pid)) silent.delete(pid);
  for (const pid of pids) if (!silent.has(pid)) {
    silent.set(pid, null);
    const script = `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}";@{cmd=$p.CommandLine;started=([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()}|ConvertTo-Json -Compress`;
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 15000 }, (err, out) => {
      if (!silent.has(pid)) return;
      try {
        const { cmd, started } = JSON.parse(out);
        let history = '';
        try { history = fs.readFileSync(path.join(home, '.gemini', 'antigravity-cli', 'history.jsonl'), 'utf8'); } catch {}
        silent.set(pid, silentAgySession(pid, cmd, started, history));
      } catch { silent.delete(pid); } // the process ended or the lookup failed; try again next time
    });
  }
  return [...silent.values()].filter(Boolean);
}

function refresh() {
  const workspaces = openWorkspaces(storageFile);
  sessions = [...trackTurns(turns, claudeSessions(claudeDir, running)), ...hookSessions(stateDir, running, Date.now()), ...silentSessions()]
    .map((s) => ({ ...s, ...locate(s.cwd, workspaces), dismissed: dismissed[s.key] === s.since }))
    .sort((a, b) => a.since - b.since);
  const next = JSON.stringify(sessions);
  if (next === payload) return;
  payload = next;
  for (const res of clients) res.write(`data: ${payload}\n\n`);
}

function dismiss(session, on) {
  if (on) dismissed[session.key] = session.since; else delete dismissed[session.key];
  const live = new Set(sessions.map((s) => s.key));
  dismissed = Object.fromEntries(Object.entries(dismissed).filter(([k]) => live.has(k)));
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(dismissedFile, JSON.stringify(dismissed));
  refresh();
}

function openWindow(session) {
  if (!session.target) return;
  if (!focuser) startFocuser();
  focuser.stdin.write(`${session.target}\n`);
}

let focuser = null;
function startFocuser() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'focus.ps1'), codeExe],
    { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true, env });
  const gone = () => { if (focuser === child) focuser = null; }; // the next click starts a new one
  child.on('error', (e) => { console.error('Could not start the window switcher:', e.message); gone(); }).on('exit', gone);
  child.stdin.on('error', gone);
  focuser = child;
}

const actions = { open: openWindow, dismiss: (s) => dismiss(s, true), restore: (s) => dismiss(s, false) };

const server = http.createServer((req, res) => {
  const end = (code, text = '') => { res.writeHead(code); res.end(text); };
  // Only this page may talk to the server, not other websites open in the browser.
  const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  if (!hosts.includes(req.headers.host)) return end(403);
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  if (req.method === 'GET' && req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(`data: ${payload}\n\n`);
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }
  if (req.method === 'POST') {
    if (!hosts.some((h) => req.headers.origin === `http://${h}`)) return end(403);
    const url = new URL(req.url, 'http://localhost');
    const action = Object.hasOwn(actions, url.pathname.slice(1)) && actions[url.pathname.slice(1)];
    const session = sessions.find((s) => s.key === url.searchParams.get('key'));
    if (!action || !session) return end(404);
    action(session);
    return end(204);
  }
  end(404);
});

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. whoswaiting may already be running: http://localhost:${PORT}` : e.message);
  process.exit(1);
});

refreshProcesses().then(() => {
  refresh();
  startFocuser();
  server.listen(PORT, '127.0.0.1', () => console.log(`whoswaiting: http://localhost:${PORT}`));
  setInterval(refresh, 1500);
  (async function loop() { await refreshProcesses(); setTimeout(loop, 8000); })();
});
