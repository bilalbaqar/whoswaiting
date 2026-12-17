// Called by Codex and Antigravity hooks: node hook.js <codex|agy> <event>
// Must never break the agent: every failure is swallowed and the exit code is always 0.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { nextState, stateDir, isAlive } = require('./lib');

const [tool, event] = process.argv.slice(2);
const exe = { codex: 'codex.exe', agy: 'agy.exe' }[tool];

// The hook's parent is a short-lived shell, so walk up to the agent itself.
function findAgentPid() {
  const script = `$p=${process.ppid};for($i=0;$i -lt 8 -and $p;$i++){$q=Get-CimInstance Win32_Process -Filter "ProcessId=$p";if(!$q){break};if($q.Name -eq '${exe}'){$p;break};$p=$q.ParentProcessId}`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 8000, windowsHide: true });
  return Number(out.toString().trim()) || null;
}

function run(raw) {
  const input = JSON.parse(raw);
  const id = input.rootConversationId || input.conversationId || input.session_id;
  if (!id || !/^[\w-]+$/.test(id)) return;
  const file = path.join(stateDir, `${tool}-${id}.json`);
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}

  const next = nextState(prev, tool, event, input, Date.now());
  if (!next) return;
  if (!next.pid || !isAlive(next.pid)) {
    try { next.pid = findAgentPid(); } catch { next.pid = null; }
  }
  fs.mkdirSync(stateDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next));
  fs.renameSync(tmp, file);
}

let raw = '';
process.stdin.on('data', (c) => (raw += c)).on('end', () => {
  try { run(raw); } catch {}
  if (tool === 'agy') process.stdout.write('{}'); // Antigravity expects JSON; {} means "no opinion"
});
