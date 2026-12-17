const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');

const home = os.homedir();
const dataDir = process.env.WHOSWAITING_DIR || path.join(home, '.whoswaiting');
const stateDir = path.join(dataDir, 'sessions');
const SLOW_TOOL_MS = 60_000;

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 140);

// Turns one hook event into the session's new record, or null when nothing changes.
function nextState(prev, tool, event, input, now) {
  const isSubagent = Boolean(
    input.agent_id || (input.rootConversationId && input.conversationId !== input.rootConversationId));
  let status, reason = '';
  switch (event) {
    case 'UserPromptSubmit':
    case 'PreInvocation':
    case 'PostToolUse': status = 'working'; break;
    case 'PreToolUse': {
      const name = input.toolCall?.name || input.tool_name || '';
      if (name === 'ask_question') { status = 'waiting'; reason = 'asked you a question'; }
      else { status = 'tool'; reason = name; }
      break;
    }
    case 'PermissionRequest': status = 'waiting'; reason = 'needs permission'; break;
    case 'Stop':
      if (isSubagent || input.fullyIdle === false) return null;
      status = 'waiting'; reason = 'finished its turn';
      break;
    default: return null;
  }
  if (isSubagent && status === 'working' && prev?.status === 'waiting') return null;
  const finished = prev?.reason === 'finished its turn';
  const turnStart = !prev || finished || event === 'UserPromptSubmit' ? now : prev.turnStart || prev.since;
  const prompt = isSubagent ? '' : oneLine(input.prompt || input.lastUserInput);
  return {
    tool,
    id: input.rootConversationId || input.conversationId || input.session_id,
    pid: prev?.pid || null,
    cwd: prev?.cwd || input.cwd || input.workspacePaths?.[0] || '',
    title: prompt || prev?.title || '',
    status, reason,
    since: prev && prev.status === status && prev.reason === reason ? prev.since : now,
    turnStart,
    ran: event === 'Stop' && !finished ? now - turnStart : prev?.ran,
    updated: now,
  };
}

// running: Map(pid -> lowercase exe name); guards against a PID reused by another program.
function claudeSessions(dir, running) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)); } catch {}
  return files.map((f) => readJson(path.join(dir, f)))
    .filter((s) => s && s.kind === 'interactive' && running.get(s.pid) === 'claude.exe')
    .map((s) => ({
      key: `claude-${s.sessionId}`, tool: 'claude', cwd: s.cwd || '', title: s.name || '',
      // Anything that isn't "busy" counts as waiting, so an unknown status is shown, not hidden.
      status: s.status === 'busy' ? 'working' : 'waiting',
      // "shell": the turn is over but a background command (a dev server, say) is still running.
      reason: s.status === 'shell' ? 'finished its turn, background command still running'
        : s.waitingFor ? `needs you: ${oneLine(s.waitingFor)}`
        : s.status === 'idle' ? 'finished its turn' : '',
      since: s.statusUpdatedAt || s.updatedAt || s.startedAt,
    }));
}

// Claude's files hold only the current status, so remember when each turn began.
// A permission prompt pauses a turn; only "finished" ends it.
function trackTurns(turns, sessions) {
  for (const s of sessions) {
    let turn = turns.get(s.key);
    if (s.status === 'working') {
      if (!turn || turn.ran !== undefined) turns.set(s.key, (turn = { start: s.since }));
    } else if (turn && turn.ran === undefined && s.reason.startsWith('finished')) turn.ran = s.since - turn.start;
    s.turnStart = turn?.start ?? s.since;
    s.ran = turn?.ran;
  }
  return sessions;
}

function hookSessions(dir, running, now) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch {}
  const newestByPid = new Map();
  for (const f of files) {
    const s = readJson(path.join(dir, f));
    if (!s || running.get(s.pid) !== `${s.tool}.exe`) continue;
    // One terminal shows one conversation; /new leaves the previous record behind.
    const other = newestByPid.get(s.pid);
    if (!other || s.updated > other.updated) newestByPid.set(s.pid, s);
  }
  return [...newestByPid.values()].map((s) => {
    const base = { key: `${s.tool}-${s.id}`, tool: s.tool, cwd: s.cwd, title: s.title, since: s.since, turnStart: s.turnStart || s.since, ran: s.ran };
    if (s.status !== 'tool') return { ...base, status: s.status, reason: s.reason };
    // Antigravity has no permission event: a tool that has not returned may be an approval prompt.
    return now - s.since > SLOW_TOOL_MS
      ? { ...base, status: 'check', reason: `${s.reason || 'a tool'} hasn't returned, may need approval` }
      : { ...base, status: 'working', reason: '' };
  });
}

// PIDs of Antigravity sessions that have never reported, e.g. opened before the hooks were installed.
function silentAgyPids(dir, running) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.startsWith('agy-') && f.endsWith('.json')); } catch {}
  const known = new Set(files.map((f) => readJson(path.join(dir, f))?.pid));
  return [...running].filter(([pid, name]) => name === 'agy.exe' && !known.has(pid)).map(([pid]) => pid);
}

// Finds a resumed conversation's folder and last prompt in Antigravity's history.
function silentAgySession(pid, commandLine, started, historyText) {
  const id = /--(?:conversation|resume)[= ]"?([\w-]+)/.exec(commandLine || '')?.[1];
  let last = {};
  if (id) for (const line of historyText.split('\n')) {
    if (!line.includes(id)) continue;
    try { const entry = JSON.parse(line); if (entry.conversationId === id) last = entry; } catch {}
  }
  return {
    key: `agy-pid-${pid}`, tool: 'agy', cwd: last.workspace || '', title: oneLine(last.display),
    status: 'silent', reason: 'not reporting yet: send a prompt, or restart it if that changes nothing',
    since: started, turnStart: started,
  };
}

function parseJsonc(text) {
  return JSON.parse(text
    .replace(/"(?:\\.|[^"\\])*"|\/\/.*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : ''))
    .replace(/,(\s*[}\]])/g, '$1'));
}

// VS Code's open windows: [{ name, target, folders }]
function openWorkspaces(storageFile) {
  const state = readJson(storageFile)?.windowsState || {};
  const result = new Map();
  for (const w of [...(state.openedWindows || []), state.lastActiveWindow]) {
    try {
      const uri = w?.workspaceIdentifier?.configURIPath || w?.folder;
      if (!uri?.startsWith('file:') || result.has(uri)) continue;
      const target = fileURLToPath(uri);
      if (w.folder) { result.set(uri, { name: path.basename(target), target, folders: [target] }); continue; }
      const folders = (parseJsonc(fs.readFileSync(target, 'utf8')).folders || [])
        .filter((f) => f.path).map((f) => path.resolve(path.dirname(target), f.path));
      result.set(uri, { name: path.basename(target, '.code-workspace'), target, folders });
    } catch {} // a moved or malformed workspace must not take the board down
  }
  return [...result.values()];
}

const norm = (p) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');

// The window whose folder most closely contains cwd; otherwise the folder itself.
function locate(cwd, workspaces) {
  if (!cwd) return { name: 'Unknown workspace', target: null };
  const dir = norm(cwd);
  let best = null, bestLength = -1;
  for (const w of workspaces) for (const f of w.folders) {
    const folder = norm(f);
    if ((dir === folder || dir.startsWith(folder + path.sep)) && folder.length > bestLength) {
      best = w; bestLength = folder.length;
    }
  }
  return best ? { name: best.name, target: best.target } : { name: path.basename(cwd) || cwd, target: cwd };
}

module.exports = {
  home, dataDir, stateDir, isAlive, readJson, nextState, claudeSessions, trackTurns, hookSessions, silentAgyPids, silentAgySession, parseJsonc, openWorkspaces, locate,
};
