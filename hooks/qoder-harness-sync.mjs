import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const MIRROR = "C:/Users/lop/.qoder-cn/qoder-harness-repo";
const REMOTE_URL = "https://github.com/lop-spec/qoder-harness.git";
const PROXY = "http://127.0.0.1:10808";
const SOURCES = [
  { sub: "hooks", dir: "C:/Users/lop/.qoder-cn/hooks" },
  { sub: "session-effort", dir: "C:/Users/lop/Documents/Agent/harness优化/qoder-session-effort" },
  { sub: "tokenhub-usage", dir: "C:/Users/lop/Documents/Agent/harness优化/tokenhub-usage" },
];
const SECRET_RE = /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

const env = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  HTTPS_PROXY: PROXY,
  HTTP_PROXY: PROXY,
};

function run(cmd, args, cwd, timeout = 45000) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout, windowsHide: true, env, maxBuffer: 16 << 20 });
  if (r.error) throw new Error(`${cmd} ${args.join(" ")} error: ${r.error.message}`);
  return { code: r.status ?? 1, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}
function git(args, cwd, timeout = 45000) {
  const r = run("git", ["-c", `http.proxy=${PROXY}`, ...args], cwd, timeout);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.err || r.out}`);
  return r.out;
}

function ensureMirror() {
  fs.mkdirSync(MIRROR, { recursive: true });
  if (!fs.existsSync(path.join(MIRROR, ".git"))) {
    git(["init", "-b", "main"], MIRROR);
  }
  const rem = run("git", ["remote", "get-url", "origin"], MIRROR).out;
  if (!rem) git(["remote", "add", "origin", REMOTE_URL], MIRROR);
  git(["config", "http.proxy", PROXY], MIRROR);
  git(["config", "user.name", "cloundcli"], MIRROR);
  git(["config", "user.email", "1781297309@qq.com"], MIRROR);
}

const README_TEXT = `# Qoder Harness 配置与补丁同步仓

本仓统一同步本机 Qoder 相关的可维护源码与钩子配置（由 \`hooks/qoder-harness-sync.mjs\` 自动同步并推送）。

## 目录结构
- \`hooks/\`：Qoder 原生钩子脚本源码，正本位于本机 \`~/.qoder-cn/hooks\`。
- \`session-effort/\`：Qoder 每会话独立推理强度补丁工程，正本位于本机 \`harness优化/qoder-session-effort\`。
- \`tokenhub-usage/\`：Qoder TokenHub 用量费用插件，正本位于本机 \`harness优化/tokenhub-usage\`。

## 安全约定
- 只同步源仓中已被 git 跟踪（且未被 \`.gitignore\` 忽略）的文件。
- 严禁提交含明文 \`apiKey\` 的 \`settings.json\`、任何凭据/token、\`stage/\`、\`backup/\`、\`state/\` 二进制或运行状态产物。
- 推送前脚本会对所有入库文件做明文密钥扫描，命中即拒绝推送。
`;

function mirrorFiles() {
  const allToWrite = [];
  for (const { sub, dir } of SOURCES) {
    if (!fs.existsSync(dir)) continue;
    const tracked = git(["ls-files"], dir).split("\n").map(s => s.trim()).filter(Boolean);
    for (const rel of tracked) {
      const src = path.join(dir, rel);
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
      const content = fs.readFileSync(src);
      const text = content.toString("utf8");
      if (SECRET_RE.test(text)) throw new Error(`Secret pattern detected in ${sub}/${rel}; refusing to push`);
      const dst = path.join(MIRROR, sub, rel);
      allToWrite.push({ dst, content });
    }
  }
  allToWrite.push({ dst: path.join(MIRROR, "README.md"), content: Buffer.from(README_TEXT, "utf8") });

  for (const { sub } of SOURCES) {
    const targetDir = path.join(MIRROR, sub);
    if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true });
  }
  for (const { dst, content } of allToWrite) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, content);
  }
  return allToWrite.length;
}

function main() {
  ensureMirror();
  const count = mirrorFiles();
  git(["add", "-A"], MIRROR);
  const staged = run("git", ["diff", "--cached", "--name-only"], MIRROR).out !== "";
  let committed = false;
  if (staged) {
    git(["commit", "-m", `chore(qoder): sync Qoder harness hooks and patches (${new Date().toISOString()})`], MIRROR);
    committed = true;
  }
  run("git", ["fetch", "origin", "main"], MIRROR, 45000);
  const hasOriginMain = run("git", ["rev-parse", "--verify", "origin/main"], MIRROR).code === 0;
  if (hasOriginMain) {
    const base = run("git", ["merge-base", "HEAD", "origin/main"], MIRROR);
    if (base.code !== 0 || base.out !== git(["rev-parse", "origin/main"], MIRROR)) {
      git(["rebase", "origin/main"], MIRROR);
    }
  }
  const head = git(["rev-parse", "HEAD"], MIRROR);
  let ahead = 1;
  if (hasOriginMain) ahead = Number(git(["rev-list", "--count", "origin/main..HEAD"], MIRROR)) || 0;
  if (ahead > 0 || !hasOriginMain) {
    git(["push", "-u", "origin", "main"], MIRROR, 60000);
  }
  run("git", ["fetch", "origin", "main"], MIRROR, 45000);
  const remoteHead = git(["rev-parse", "origin/main"], MIRROR);
  const localHead = git(["rev-parse", "HEAD"], MIRROR);
  if (localHead !== remoteHead) throw new Error(`Remote SHA mismatch after push: local=${localHead} remote=${remoteHead}`);
  process.stdout.write(JSON.stringify({ ok: true, repo: "https://github.com/lop-spec/qoder-harness", commit: localHead, files: count, committed, pushed: ahead > 0 || !hasOriginMain }) + "\n");
}

try { main(); } catch (e) {
  process.stderr.write(`qoder-harness-sync failed: ${e.message}\n`);
  process.exit(1);
}
