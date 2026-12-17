// Adds (or with --remove, deletes) whoswaiting's entries in the global Codex and
// Antigravity hook files. Other hooks are kept, and the old file is backed up first.
const fs = require('fs');
const path = require('path');
const { home } = require('./lib');

const remove = process.argv.includes('--remove');
const script = path.join(__dirname, 'hook.js').replace(/\\/g, '/');
if (/\s/.test(script)) throw new Error('Move whoswaiting to a path without spaces first: ' + script);
const handler = (tool, event) => ({ type: 'command', command: `node ${script} ${tool} ${event}`, timeout: 15 });

function update(file, change) {
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const config = before.trim() ? JSON.parse(before) : {}; // invalid JSON stops here, untouched
  change(config);
  const after = JSON.stringify(config, null, 2) + '\n';
  if (after === before || (!before && remove)) return console.log('No change:', file);
  if (before) fs.copyFileSync(file, `${file}.whoswaiting-backup`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, after);
  console.log(remove ? 'Removed from:' : 'Installed in:', file);
}

update(path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'hooks.json'), (config) => {
  config.hooks ||= {};
  for (const event of ['UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop']) {
    const others = (config.hooks[event] || []).filter((g) => !JSON.stringify(g).includes('whoswaiting/hook.js'));
    config.hooks[event] = remove ? others : [...others, { hooks: [handler('codex', event)] }];
    if (!config.hooks[event].length) delete config.hooks[event];
  }
});

update(path.join(home, '.gemini', 'config', 'hooks.json'), (config) => {
  delete config['whoswaiting'];
  if (remove) return;
  config['whoswaiting'] = {
    PreInvocation: [handler('agy', 'PreInvocation')],
    PreToolUse: [{ matcher: '*', hooks: [handler('agy', 'PreToolUse')] }],
    PostToolUse: [{ matcher: '*', hooks: [handler('agy', 'PostToolUse')] }],
    Stop: [handler('agy', 'Stop')],
  };
});
