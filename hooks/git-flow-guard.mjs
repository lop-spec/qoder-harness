import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import os from 'node:os';

const HOME_DIR = path.join(os.homedir(), '.qoder-cn', 'hooks');
const CFG_PATH = process.env.GIT_FLOW_GUARD_CONFIG || path.join(HOME_DIR, 'git-flow-repos.json');
const STATE_DIR = path.join(HOME_DIR, 'state');
const BYPASS_FILE = path.join(HOME_DIR, 'readonly-off');
const MODE = process.argv[2] || '';
const REFRESH_TTL_MS = 20 * 60 * 1000;

function loadCfg() {
  try {
    return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  } catch {
    return { remoteKeywords: ['aipass-dual-sync'], selfOwnedNames: ['aipass-dual-sync', 'ops-release'], readonlyRepoPaths: [] };
  }
}
function git(args, cwd, timeout = 3000) {
  try {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 16 << 20 });
    return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
  } catch { return { code: 1, out: '', err: '' }; }
}
const norm = p => {
  try { return fs.realpathSync.native(p).replace(/\\/g, '/'); }
  catch { return String(p).replace(/\\/g, '/'); }
};
const eqDir = (a, b) => a.toLowerCase() === b.toLowerCase();
const inside = (filePath, dir) => {
  const f = norm(filePath).toLowerCase(), d = dir.toLowerCase();
  return f === d || f.startsWith(d + '/');
};

function repoInfo(dir, cfg) {
  const d = norm(dir);
  if (!fs.existsSync(d)) return { ok: false, readonly: false, top: d, name: '' };
  const t = git(['rev-parse', '--show-toplevel'], d);
  if (t.code !== 0 || !t.out) return { ok: false, readonly: false, top: d, name: '' };
  const top = norm(t.out);
  const rem = git(['remote', 'get-url', 'origin'], top).out;
  const cleanUrl = rem.replace(/\.git$/, '');
  const m = /[:/]([^/:]+)\/([^/]+)$/.exec(cleanUrl);
  const ns = m ? m[1] : '', name = m ? m[2] : '';
  const localOnly = (cfg.localOnlyPaths || []).some(lp => eqDir(top, norm(lp)));
  const flow = localOnly || (cfg.remoteKeywords || []).some(k => (rem || '').includes(k));
  const selfNames = cfg.selfOwnedNames || ['aipass-dual-sync', 'ops-release'];
  const explicitRO = (cfg.readonlyRepoPaths || []).some(rp => eqDir(top, norm(rp)));
  const companyNS = ns === 'chengduzhihuige' || ns.startsWith('RD-Department');
  const companyRemote = companyNS || /(?:gitee\.com[:/])(?:chengduzhihuige|RD-Department)/i.test(rem);
  const selfOwned = localOnly || selfNames.includes(name) || (!explicitRO && flow);
  const readonly = !selfOwned && !cfgBypass() && (explicitRO || (companyNS && !selfNames.includes(name)));
  return { ok: true, readonly, flow, localOnly, companyRemote, top, name, ns, rem, remoteUrl: rem };
}
function cfgBypass() {
  try { return fs.existsSync(BYPASS_FILE); } catch { return false; }
}

function stateFile(prefix, sid) {
  const safe = String(sid || 'default').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return path.join(STATE_DIR, `${prefix}-${safe}.json`);
}
function readJson(f, def) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return def; }
}
function writeJson(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, f);
}

function findReadonlyRepoInText(text, cwd, cfg) {
  if (!text) return null;
  const s = norm(text).toLowerCase();
  for (const rp of (cfg.readonlyRepoPaths || [])) {
    const r = norm(rp);
    if (s.includes(r.toLowerCase())) return r;
  }
  if (cwd) {
    const r = repoInfo(cwd, cfg);
    if (r.ok && r.readonly) return r.top;
  }
  const m = /git\s+-C\s+("[^"]+"|'[^']+'|\S+)/.exec(text);
  if (m) {
    const gd = m[1].replace(/^['"]|['"]$/g, '');
    const r = repoInfo(gd, cfg);
    if (r.ok && r.readonly) return r.top;
  }
  return null;
}

function bashWritesReadonly(cmd, cfg, cwdInRo, cwdTop) {
  const c = cmd.replace(/\\/g, '/');
  const lc = c.toLowerCase();
  const cM = /\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/.exec(cmd);
  let gitTargetIsRO = cwdInRo;
  if (cM) {
    const gd = cM[1].replace(/^['"]|['"]$/g, '');
    if (fs.existsSync(gd)) { const r = repoInfo(gd, cfg); gitTargetIsRO = r.ok && r.readonly; }
    else gitTargetIsRO = false;
  }
  if (gitTargetIsRO) {
    if (/\bgit\b[^\n;|&]*\b(?:commit|push|reset|rebase|merge|cherry-pick|revert|apply|am|stash|clean|update-ref)\b/.test(cmd)) return true;
    if (/\bgit\b[^\n;|&]*\bpull\b(?![^\n]*--ff-only)/.test(cmd)) return true;
    if (/\bgit\b[^\n;|&]*\b(?:checkout|switch)\b/.test(cmd)) return true;
    if (/\bgit\b[^\n;|&]*\bbranch\s+-[dD]\b/.test(cmd)) return true;
    if (/\bgit\b[^\n;|&]*\btag\s+-[dD]\b/.test(cmd)) return true;
  }
  const rps = (cfg.readonlyRepoPaths || []).concat(cwdInRo && cwdTop ? [cwdTop] : []);
  for (const rp of rps) {
    if (lc.includes(rp.toLowerCase())) {
      if (/\b(rm|mv|cp|tee)\b/.test(c) || /\bsed\s+-i\b/.test(c)) return true;
      const redirs = [...c.matchAll(/>>?\s*["']?([^\s"';|&]+)["']?/g)].map(m => m[1]);
      for (const r of redirs) if (inside(r, rp)) return true;
      if (/\b(writeFileSync|writeFile|rmSync|unlinkSync)\b/.test(c)) return true;
    }
  }
  return false;
}

function refreshReadonly(top, cfg, sid, toolName, filePath) {
  const sf = stateFile('ro-refresh', sid);
  const st = readJson(sf, {});
  const now = Date.now();
  const prev = st[top];
  if (prev && now - prev.at < REFRESH_TTL_MS) return;

  const isBareNoWT = fs.readdirSync(top).filter(n => n !== '.git').length === 0;
  const f = git(['fetch', '--prune', 'origin'], top, 8000);
  let pulled = false;
  if (!isBareNoWT && f.code === 0) {
    const clean = git(['status', '--porcelain'], top).out === '';
    const up = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], top);
    if (clean && up.code === 0 && up.out.startsWith('origin/')) {
      const ff = git(['merge-base', '--is-ancestor', 'HEAD', '@{u}'], top);
      if (ff.code === 0) {
        const p = git(['pull', '--ff-only'], top, 8000);
        pulled = p.code === 0;
      }
    }
  }
  const br = git(['branch', '--show-current'], top).out || '(detached)';
  const upBr = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], top).out || 'origin/HEAD';
  const head = git(['log', '-1', '--format=%h %ad %an %s', '--date=format:%m-%d %H:%M', 'HEAD'], top).out;
  const remoteHead = git(['log', '-1', '--format=%h %ad %s', '--date=format:%m-%d %H:%M', upBr], top).out;
  const recent = git(['log', '-5', '--format=%h %ad %s', '--date=format:%m-%d %H:%M', 'HEAD'], top).out;
  const remoteRecent = git(['log', '-5', '--format=%h %ad %s', '--date=format:%m-%d %H:%M', upBr], top).out;
  const cfgFiles = (() => {
    try {
      return fs.readdirSync(top).filter(n => /readme|config|\.ya?ml$|\.toml$|go\.mod|package\.json|dockerfile|settings/i.test(n)).slice(0, 12);
    } catch { return []; }
  })();

  st[top] = { at: now };
  writeJson(sf, st);

  const ctx = [
    `【只读仓已同步最新】${top}`,
    `远端同步: fetch ${f.code === 0 ? '成功' : '超时或失败（展示本地已知最新）'}${pulled ? '，已快进更新到最新' : ''}`,
    `本地分支 ${br} HEAD: ${head}`,
    `上游 ${upBr} 最新: ${remoteHead}`,
    '本地最近 5 条提交:\n' + (recent || '-'),
    (head !== remoteHead ? `上游 ${upBr} 最近 5 条提交（最新改动参考）:\n` + (remoteRecent || '-') + '\n' : ''),
    `根目录相关配置/说明文件: ${cfgFiles.join(', ') || '（见完整目录树）'}`,
    `规则: 本仓为他人创建的公司仓，模型本地只读（不可修改文件/本地提交/切分支）；查看其他分支用 git log/show ${upBr}，查代码可用 Read/Grep。`
  ].filter(Boolean).join('\n');

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: ctx }
  }));
  process.exit(0);
}

function block(msg) { process.stderr.write(msg + '\n'); process.exit(2); }

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {
  const timer = setTimeout(() => process.exit(0), MODE === 'stop' ? 40000 : 18000);
  try {
    const ev = JSON.parse(raw || '{}');
    const cfg = loadCfg();
    const sid = ev.session_id || process.env.QODER_SESSION_ID || 'default';
    const toolName = String(ev.tool_name || '');
    const cwd = ev.cwd || process.env.QODER_CWD || process.cwd();

    if (MODE === 'track') {
      if (!/^(Write|Edit|create_file|search_replace|edit_file)$/.test(toolName)) { clearTimeout(timer); process.exit(0); }
      const fp = ev.tool_input?.file_path || ev.tool_input?.filePath || process.env.QODER_TOOL_INPUT_FILE_PATH || '';
      if (!fp || !path.isAbsolute(fp)) { clearTimeout(timer); process.exit(0); }
      const dir = fs.existsSync(fp) && fs.statSync(fp).isDirectory() ? fp : path.dirname(fp);
      const r = repoInfo(dir, cfg);
      if (!r.ok || !r.flow) { clearTimeout(timer); process.exit(0); }
      const st = readStateFlow(sid);
      const rel = path.relative(r.top, fp).replace(/\\/g, '/');
      st.touched[r.top] = Array.from(new Set([...(st.touched[r.top] || []), rel]));
      writeJson(stateFile('git-flow', sid), st);
      clearTimeout(timer); process.exit(0);
    }

    if (MODE === 'stop') {
      const st = readJson(stateFile('git-flow', sid), { touched: {} });
      const tops = Object.keys(st.touched || {});
      if (!tops.length) { clearTimeout(timer); process.exit(0); }
      const problems = [];
      for (const top of tops) {
        if (!fs.existsSync(top)) continue;
        const r = repoInfo(top, cfg);
        if (!r.ok || !r.flow) continue;
        const files = st.touched[top] || [];
        const dirty = git(['status', '--porcelain', '--', ...files], top);
        if (dirty.code === 0 && dirty.out) {
          problems.push(`${top}: 本会话修改的 ${dirty.out.split('\n').filter(Boolean).length} 个文件尚未提交 git`);
        }
        const up = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], top);
        const br = git(['rev-parse', '--abbrev-ref', 'HEAD'], top).out || 'HEAD';
        if (r.localOnly || (!r.rem && up.code !== 0)) continue;
        const targetLabel = r.companyRemote ? 'Gitee（公司仓）' : (/github\.com/i.test(r.rem) ? 'GitHub' : '远端 origin');
        if (up.code !== 0 || !up.out) {
          problems.push(`${top}: 分支 ${br} 未关联远端上游分支（尚未推送到 ${targetLabel}）`);
        } else {
          const n = git(['rev-list', '--count', `${up.out}..HEAD`], top);
          if (n.code === 0 && Number(n.out) > 0) problems.push(`${top}: 分支 ${br} 有 ${n.out} 个提交尚未推送到 ${targetLabel}`);
        }
      }
      const qoderRoots = [path.join(HOME_DIR), path.resolve(HOME_DIR, '../../Documents/Agent/harness优化/qoder-session-effort'), path.join(HOME_DIR, '..', 'qoder-harness-repo')];
      const qoderRelated = tops.some(t => qoderRoots.some(r => eqDir(norm(t), norm(r)) || inside(t, r)));
      if (qoderRelated && !problems.some(p => p.includes('尚未提交 git'))) {
        try {
          const s = spawnSync(process.execPath, [path.join(HOME_DIR, 'qoder-harness-sync.mjs')], { encoding: 'utf8', timeout: 35000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
          if (s.status !== 0) problems.push(`Qoder 相关改动未同步到 GitHub lop-spec/qoder-harness: ${String(s.stderr || s.stdout || '').trim().slice(0, 300)}`);
        } catch (err) {
          problems.push(`Qoder 相关改动同步 GitHub 异常: ${String(err && err.message || err).slice(0, 200)}`);
        }
      }
      if (problems.length) {
        if (ev.stop_hook_active === true) { clearTimeout(timer); process.exit(0); }
        const hint = problems.some(p => p.includes('推送'))
          ? '请立即执行 git add <你本次改的文件> && git commit -m "<类型>(<范围>): <做了什么与原因>" && git push；完成后即可结束（若 push 遇凭据/网络错误请如实报告）。'
          : '本地档只需提交无需推送：请立即执行 git add <你本次改的文件> && git commit -m "<类型>(<范围>): <做了什么与原因>"，完成后即可结束。';
        block('【Git 留痕门禁】本会话修改了受管自有仓库，按要求必须提交（远端仓还需推送到对应远端）才能结束：\n- ' + problems.join('\n- ') + '\n' + hint);
      }
      clearTimeout(timer); process.exit(0);
    }

    if (MODE === 'pre') {
      // 1) 非自有公司仓：Edit/Write 禁写
      if (/^(Write|Edit|create_file|search_replace|edit_file)$/.test(toolName)) {
        const fp = ev.tool_input?.file_path || ev.tool_input?.filePath || process.env.QODER_TOOL_INPUT_FILE_PATH || '';
        if (fp) {
          const dir = fs.existsSync(fp) && fs.statSync(fp).isDirectory() ? fp : path.dirname(fp);
          const r = repoInfo(dir, cfg);
          if (r.ok && r.readonly) block(`【只读门禁】${r.top} 非你本人创建（公司仓只读），禁止用编辑工具修改本地文件。如需查看最新代码直接 Read/Grep（会自动同步上游最新）。`);
        }
        clearTimeout(timer); process.exit(0);
      }

      // 2) Bash：禁写 + 自动同步最新
      if (/^(Bash|run_in_terminal)$/.test(toolName)) {
        const cmd = String(ev.tool_input?.command || '');
        if (!cmd) { clearTimeout(timer); process.exit(0); }

        const roTop = findReadonlyRepoInText(cmd, cwd, cfg);
        const cwdInfo = repoInfo(cwd, cfg);
        const cwdInRo = cwdInfo.ok && cwdInfo.readonly;
        if (bashWritesReadonly(cmd, cfg, cwdInRo, cwdInfo.top)) {
          const which = roTop || cwdInfo.top;
          block(`【只读门禁】${which} 非你本人创建（公司仓只读），禁止本地修改/commit/push/切分支/回退。允许：git fetch、git pull --ff-only、git log/show/diff/status 与 Read/Grep；读其他分支用 git show origin/<分支>:<文件>。`);
        }

        // 自有仓原有 Git 纪律检查
        if (/--no-verify\b|--no-gpg-sign\b/.test(cmd)) block('【Git 留痕门禁】禁止 --no-verify / --no-gpg-sign 跳过钩子，请去掉该参数。');
        if (/\bgit\b[^\n;|&]*\bpush\b[^\n;|&]*(\s-f\b|--force\b|--force-with-lease\b)/.test(cmd)) block('【Git 留痕门禁】禁止强推（--force / -f），请使用正常 push 或新分支。');
        if (/\bgit\b[^\n;|&]*\bcommit\b/.test(cmd)) {
          const cM = /\bgit\s+(?:-C\s+("[^"]+"|'[^']+'|\S+)\s+)?[^\n;|&]*\bcommit\b/.exec(cmd);
          let dir = cwd;
          if (cM && cM[1]) dir = cM[1].replace(/^['"]|['"]$/g, '');
          if (fs.existsSync(dir)) {
            const r = repoInfo(dir, cfg);
            if (r.ok && r.flow) {
              const low = r.top.toLowerCase(), tmpRoot = norm(os.tmpdir()).toLowerCase();
              if (low.startsWith(tmpRoot + '/') || low.startsWith('/tmp/')) block(`【Git 留痕门禁】禁止在临时目录工作副本（${r.top}）里提交，请到固定工作区提交并推送。`);
              const fm = /--file\s+(\S+)|\s-F\s+(?:"[^"]+"|'[^']+'|\S+)/.test(cmd);
              const ms = [...cmd.matchAll(/\s(?:-m|--message)(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/g)].map(m => m[1] ?? m[2] ?? m[3] ?? '');
              const msg = ms.join(' ').trim();
              if (!fm && !ms.length) block('【Git 留痕门禁】git commit 必须显式带 -m "类型(范围): 做了什么与原因"。');
              if (!fm && (msg.length < 8 || /^(wip|fix|update|commit|提交|修改|改动|test)$/i.test(msg))) block(`【Git 留痕门禁】提交说明过短或无意义（"${msg}"），请写清改了什么与为什么。`);
            }
          }
        }

        if (/\bgit\b[^\n;|&]*\b(remote\s+(?:remove|rm|set-url|add|rename)|config\s+[^\n;|&]*remote\.(?:origin|[^.\s]+)\.url)\b/.test(cmd)) {
          for (const d of touchedGitDirs(cmd, cwd)) {
            const r = repoInfo(d, cfg);
            if (!r.ok || !r.flow || r.localOnly) continue;
            if (/\b(remote\s+(?:remove|rm)\s+origin\b|remote\.origin\.url\s+"")\b/.test(cmd)) {
              block(`【Git 留痕门禁】受管仓库（${r.top}）禁止删除 origin 或清空 origin.url。若确为纯本地档，请在 git-flow-repos.json 的 localOnlyPaths 中登记。`);
            }
            if (r.companyRemote && /github\.com/i.test(cmd)) {
              block(`【Git 留痕门禁】公司仓（${r.top}）远端属于 Gitee，禁止将远端改到 github.com。`);
            }
          }
        }

        if (/\bgit\b[^\n;|&]*\bpush\b/.test(cmd)) {
          for (const seg of (cmd.match(/(?:^|[\n;|&])\s*git\b[^\n;|&]*\bpush\b[^\n;|&]*/g) || [cmd])) {
            const dirs = touchedGitDirs(seg, cwd);
            for (const d of dirs) {
              const r = repoInfo(d, cfg);
              if (!r.ok || !r.companyRemote) continue;
              if (/github\.com/i.test(seg)) {
                block(`【Git 留痕门禁】禁止将公司仓（${r.top}）推送到 GitHub；公司代码只能推送到其 Gitee 组织仓。`);
              }
              for (const m of seg.matchAll(/\bpush\s+(?:-\S+\s+)*([A-Za-z0-9_-]+)/g)) {
                const remoteName = m[1];
                if (!remoteName || remoteName.startsWith('-')) continue;
                const u = git(['remote', 'get-url', remoteName], r.top).out;
                if (u && /github\.com/i.test(u)) {
                  block(`【Git 留痕门禁】公司仓（${r.top}）禁止推送到指向 GitHub 的远端 ${remoteName}（${u}）。`);
                }
              }
            }
          }
        }

        // 首次读/操作只读仓时自动拉最新并注入摘要
        if (roTop) refreshReadonly(roTop, cfg, sid, toolName, null);
        clearTimeout(timer); process.exit(0);
      }

      // 3) Read 只读仓 → 首次自动同步并注入最新摘要
      if (/^(Read|read_file)$/.test(toolName)) {
        const fp = ev.tool_input?.file_path || ev.tool_input?.filePath || '';
        if (fp && path.isAbsolute(fp) && fs.existsSync(path.dirname(fp))) {
          const r = repoInfo(path.dirname(fp), cfg);
          if (r.ok && r.readonly) refreshReadonly(r.top, cfg, sid, toolName, fp);
        }
      }
    }
    clearTimeout(timer); process.exit(0);
  } catch {
    clearTimeout(timer); process.exit(0);
  }
});

function readStateFlow(sid) {
  return readJson(stateFile('git-flow', sid), { touched: {} });
}
function touchedGitDirs(seg, cwd) {
  const dirs = [cwd];
  for (const m of seg.matchAll(/(?:^|\s)-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))/g)) {
    const p = m[1] || m[2] || m[3];
    if (!p) continue;
    dirs.push(path.isAbsolute(p) ? p : path.resolve(cwd, p));
  }
  return dirs;
}
process.stdin.resume();
