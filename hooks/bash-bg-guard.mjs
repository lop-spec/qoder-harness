import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const STATE_DIR = path.join(os.homedir(), '.qoder-cn', 'hooks', 'state');
const DISABLE_FILE = path.join(STATE_DIR, 'bash-bg-guard-off');
const LOG_FILE = path.join(STATE_DIR, 'bash-bg-guard.jsonl');
const SSH_OPTS = '-o ControlMaster=no -o ControlPath=none';

function logAction(entry) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    try {
      if (fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    } catch {}
    fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  } catch {}
}

function deny(msg) {
  process.stderr.write(msg + '\n');
  process.exit(2);
}

// Close the private pipe fd only by preventing ssh ControlMaster daemons from outliving the command.
// Splits only on unquoted ; & | newline so ssh-like text inside quotes is never rewritten.
function injectSshNoControl(input) {
  let out = '';
  let segStart = 0;
  let inSingle = false;
  let inDouble = false;
  let changed = false;
  const flushSeg = (end) => {
    const seg = input.slice(segStart, end);
    const next = transformSegment(seg);
    if (next !== seg) changed = true;
    out += next + (end < input.length ? input[end] : '');
    segStart = end + 1;
  };
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '\\') { i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n') flushSeg(i);
  }
  flushSeg(input.length);
  return { command: out, changed };
}

function transformSegment(seg) {
  const m = /^(\s*(?:\(\s*)*)ssh(?=\s|$)/.exec(seg);
  if (!m) return seg;
  if (/\bControl(?:Master|Path|Persist)\b/.test(seg)) return seg;
  const prefix = m[1];
  return prefix + 'ssh ' + SSH_OPTS + seg.slice(prefix.length + 3);
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  const timer = setTimeout(() => process.exit(0), 8000);
  try {
    if (fs.existsSync(DISABLE_FILE)) { clearTimeout(timer); process.exit(0); }
    const ev = JSON.parse(raw || '{}');
    const toolName = String(ev.tool_name || '');
    const input = ev.tool_input || {};
    const sid = ev.session_id || process.env.QODER_SESSION_ID || 'default';

    if (/^(Bash|bash)$/i.test(toolName)) {
      const cmd = String(input.command || '');
      const keepBg = /#bg-keep\b/.test(cmd);
      if (input.run_in_background === true && !keepBg) {
        logAction({ sid, action: 'deny-run_in_background', cmd: cmd.slice(0, 160) });
        clearTimeout(timer);
        deny('【后台收敛门禁】已拦截非必要的 run_in_background=true（后台完成通知会在模型结束回合后强行唤醒模型、白耗上下文）。请改用前台 Bash 执行并显式设置 timeout（推荐 300000，最大 600000），既拿到完整输出又避免默认 120s 超时再被自动转后台。若确为必须独立长跑的后台任务，请在 command 末尾加注释 #bg-keep 后重试。');
      }
      if (!keepBg || input.run_in_background !== true) {
        const res = injectSshNoControl(cmd);
        if (res.changed) {
          logAction({ sid, action: 'inject-ssh-no-master', before: cmd.slice(0, 200), after: res.command.slice(0, 240) });
          process.stdout.write(JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              updatedInput: { ...input, command: res.command },
            },
          }));
          clearTimeout(timer);
          process.exit(0);
        }
      }
    } else if (toolName === 'Monitor') {
      const hay = String(input.command || '') + '\n' + String(input.description || '');
      if (!/\bbg-keep\b/.test(hay)) {
        logAction({ sid, action: 'deny-monitor', desc: String(input.description || '').slice(0, 120) });
        clearTimeout(timer);
        deny('【后台收敛门禁】已拦截后台 Monitor（Monitor 事件和结束通知会在回合结束后反复唤醒模型）。如需等待条件成立，请改用前台 Bash 有界循环，例如：until <检查命令>; do sleep 3; done 并设置 timeout: 300000（该写法不以 sleep 开头，不触发 sleep 拦截；条件满足即在前台立即返回结果）。如确需后台持续监听事件流，请在 description 或 command 中注明 bg-keep 后重试。');
      }
    }
  } catch {}
  clearTimeout(timer);
  process.exit(0);
});
process.stdin.resume();
