const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const lib = require('../lib');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'whoswaiting-'));
const codex = (prev, ev, extra, now) => lib.nextState(prev, 'codex', ev, { session_id: 'a', cwd: 'C:\\x', ...extra }, now);

test('codex turn: prompt, permission, tool result, stop', () => {
  let s = codex(null, 'UserPromptSubmit', { prompt: 'fix\n the bug' }, 1);
  assert.deepEqual([s.status, s.title, s.since], ['working', 'fix the bug', 1]);
  s = codex(s, 'PermissionRequest', {}, 2); assert.equal(s.reason, 'needs permission');
  s = codex(s, 'PostToolUse', {}, 3); assert.equal(s.status, 'working');
  s = codex(s, 'Stop', {}, 4); assert.deepEqual([s.status, s.since, s.title], ['waiting', 4, 'fix the bug']);
});

test('SessionEnd is ignored: Codex sends it after 30 idle minutes with the terminal open', () => {
  assert.equal(codex({ status: 'waiting' }, 'SessionEnd', {}, 5), null);
});

test('since survives repeated events of the same state', () => {
  const s = codex(null, 'UserPromptSubmit', {}, 1);
  assert.equal(codex(s, 'PostToolUse', {}, 9).since, 1);
});

test('antigravity: questions wait, subagent and partial stops do not', () => {
  const run = (ev, extra) => lib.nextState(null, 'agy', ev, { conversationId: 'r', rootConversationId: 'r', ...extra }, 1);
  assert.equal(run('PreToolUse', { toolCall: { name: 'ask_question' } }).status, 'waiting');
  assert.equal(run('PreToolUse', { toolCall: { name: 'run_command' } }).status, 'tool');
  assert.equal(run('Stop', { fullyIdle: false }), null);
  assert.equal(run('Stop', { conversationId: 'child' }), null);
  assert.equal(run('Stop', { fullyIdle: true }).status, 'waiting');
});

test('hook sessions: dead and reused PIDs drop out, newest per terminal wins, slow tools are flagged', () => {
  const dir = tmp();
  const put = (n, o) => fs.writeFileSync(path.join(dir, n + '.json'), JSON.stringify({ tool: 'agy', id: n, cwd: '', since: 1, updated: 1, status: 'waiting', ...o }));
  put('dead', { pid: 1 }); put('reused', { pid: 2 }); put('old', { pid: 3 }); put('new', { pid: 3, updated: 2 });
  put('tool', { pid: 4, status: 'tool', reason: 'run_command', since: 1000 });
  const running = new Map([[2, 'notepad.exe'], [3, 'agy.exe'], [4, 'agy.exe']]);
  const at = (now) => Object.fromEntries(lib.hookSessions(dir, running, now).map((s) => [s.key, s.status]));
  assert.deepEqual(at(2000), { 'agy-new': 'waiting', 'agy-tool': 'working' });
  assert.equal(at(100000)['agy-tool'], 'check');
});

test('claude: unknown statuses are shown as waiting, never hidden', () => {
  const dir = tmp();
  ['busy', 'idle', 'shell', 'something-new'].forEach((status, i) => fs.writeFileSync(path.join(dir, `${i + 1}.json`),
    JSON.stringify({ pid: i + 1, sessionId: status, kind: 'interactive', status, statusUpdatedAt: 5 })));
  const running = new Map([1, 2, 3, 4].map((p) => [p, 'claude.exe']));
  assert.deepEqual(lib.claudeSessions(dir, running).map((s) => s.status), ['working', 'waiting', 'waiting', 'waiting']);
});

test('sessions map to the open workspace with the closest folder', () => {
  const dir = tmp(), ws = path.join(dir, 'Big One.code-workspace');
  fs.writeFileSync(ws, '{ // note\n "folders": [{ "path": "drive" }, { "path": "drive/inner", },],\n "settings": {"u": "https://x"} }');
  const other = path.join(dir, 'drive', 'inner', 'deep');
  const storage = path.join(dir, 'storage.json');
  fs.writeFileSync(storage, JSON.stringify({ windowsState: { openedWindows: [
    { workspaceIdentifier: { configURIPath: pathToFileURL(ws).href } }, { folder: pathToFileURL(other).href },
    { folder: 'vscode-remote://ssh/x' }, { workspaceIdentifier: { configURIPath: 'file:///c:/gone.code-workspace' } }] } }));
  const open = lib.openWorkspaces(storage);
  assert.equal(open.length, 2);
  assert.equal(lib.locate(path.join(dir, 'DRIVE', 'a'), open).target, ws);
  assert.equal(lib.locate(path.join(other, 'b'), open).target, other);
  assert.equal(lib.locate(dir + '\\driveway', open).name, 'driveway');
});

test('running time spans permission prompts and tool calls, and resets each turn', () => {
  let s = codex(null, 'UserPromptSubmit', {}, 1000);
  s = codex(s, 'PermissionRequest', {}, 2000); s = codex(s, 'PostToolUse', {}, 3000);
  assert.equal(s.turnStart, 1000);
  s = codex(s, 'Stop', {}, 5000); assert.equal(s.ran, 4000);
  assert.equal(codex(s, 'UserPromptSubmit', {}, 9000).turnStart, 9000);

  const agy = (prev, ev, now) => lib.nextState(prev, 'agy', ev, { conversationId: 'r', rootConversationId: 'r' }, now);
  let a = agy(null, 'PreInvocation', 10); a = agy(a, 'PreToolUse', 20); a = agy(a, 'PostToolUse', 30); a = agy(a, 'PreInvocation', 40);
  assert.equal(a.turnStart, 10);
  a = agy(a, 'Stop', 50); assert.equal(agy(a, 'PreInvocation', 90).turnStart, 90);
});

test('claude running time: a permission prompt does not restart the clock', () => {
  const turns = new Map();
  const at = (status, reason, since) => lib.trackTurns(turns, [{ key: 'k', status, reason, since }])[0];
  assert.equal(at('waiting', 'finished its turn', 5).ran, undefined); // turn not observed
  assert.equal(at('working', '', 100).turnStart, 100);
  at('waiting', 'needs you: permission prompt', 200);
  assert.equal(at('working', '', 300).turnStart, 100);
  assert.equal(at('waiting', 'finished its turn', 400).ran, 300);
  assert.equal(at('working', '', 500).turnStart, 500);
});

test('antigravity sessions that never reported are listed, with folder and prompt from history', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'agy-x.json'), JSON.stringify({ pid: 1 }));
  assert.deepEqual(lib.silentAgyPids(dir, new Map([[1, 'agy.exe'], [2, 'agy.exe'], [3, 'code.exe']])), [2]);
  const history = [{ conversationId: 'c-1', workspace: 'C:\\w', display: 'old' }, { conversationId: 'c-1', workspace: 'C:\\w', display: 'new' },
    { conversationId: 'other', workspace: 'C:\\z', display: 'no' }].map((x) => JSON.stringify(x)).join('\n') + '\n{broken c-1';
  const s = lib.silentAgySession(2, '"agy.exe" --conversation=c-1', 5, history);
  assert.deepEqual([s.cwd, s.title, s.status, s.since], ['C:\\w', 'new', 'silent', 5]);
  assert.equal(lib.silentAgySession(2, 'agy.exe', 5, history).cwd, '');
});
