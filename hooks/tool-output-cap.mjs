import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ARCHIVE_ROOT = "C:/Users/lop/.qoder-cn/tool-output-archive";
const THRESHOLD = 5000;
const HEAD = 3000;
const TAIL = 1500;
const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const CLEAN_INTERVAL_MS = 3600_000;
const MAX_AGE_MS = 7 * 24 * 3600_000;

function cleanArchiveOccasionally() {
  try {
    fs.mkdirSync(ARCHIVE_ROOT, { recursive: true });
    const stamp = path.join(ARCHIVE_ROOT, ".last-clean");
    let last = 0;
    try { last = fs.statSync(stamp).mtimeMs; } catch {}
    if (Date.now() - last < CLEAN_INTERVAL_MS) return;
    fs.writeFileSync(stamp, String(Date.now()));
    const cutoff = Date.now() - MAX_AGE_MS;
    for (const dir of fs.readdirSync(ARCHIVE_ROOT)) {
      const sub = path.join(ARCHIVE_ROOT, dir);
      if (!fs.statSync(sub).isDirectory()) continue;
      for (const f of fs.readdirSync(sub)) {
        if (!f.endsWith(".txt")) continue;
        const fp = path.join(sub, f);
        try {
          if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp);
        } catch {}
      }
    }
  } catch {}
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  try {
    const j = JSON.parse(raw || "{}");
    const r = j.tool_response;
    let text = "";
    if (typeof r === "string") text = r;
    else if (Array.isArray(r))
      text = r.filter((x) => x && x.type === "text").map((x) => x.text).join("\n");
    else if (r && typeof r === "object") {
      if (typeof r.stdout === "string" || typeof r.stderr === "string")
        text = (r.stdout || "") + (r.stderr ? "\n[stderr]\n" + r.stderr : "");
      else if (typeof r.content === "string") text = r.content;
      else if (Array.isArray(r.content))
        text = r.content.filter((x) => x && x.type === "text").map((x) => x.text).join("\n");
      else if (typeof r.output === "string") text = r.output;
    }
    if (!text || text.length <= THRESHOLD) return process.exit(0);

    let archivePath = "";
    try {
      const sid = String(j.session_id || "default").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default";
      const tid = String(j.tool_use_id || "tool").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "tool";
      const rand = crypto.randomBytes(3).toString("hex");
      const dir = path.join(ARCHIVE_ROOT, sid);
      fs.mkdirSync(dir, { recursive: true });
      const inputHint = (typeof j.tool_input === "string" ? j.tool_input : JSON.stringify(j.tool_input || {})).replace(/\s+/g, " ").slice(0, 200);
      const body = text.length > MAX_ARCHIVE_BYTES ? text.slice(0, MAX_ARCHIVE_BYTES) : text;
      const fp = path.join(dir, `${Date.now()}-${tid}-${rand}.txt`);
      fs.writeFileSync(fp, `# tool=${String(j.tool_name || "")} input=${inputHint}\n${body}`, "utf8");
      archivePath = fp.replace(/\\/g, "/");
      cleanArchiveOccasionally();
    } catch {}

    const midNote = archivePath
      ? `完整原文已归档至 ${archivePath}（原文 ${text.length} 字符，此处截去中间 ${text.length - HEAD - TAIL} 字符）；通常无需查看，仅当答案依赖被截去的中段数据时才检索该文件：优先用 Grep 按关键词定位，或用 Read 带 offset/limit 只读所需中段，不要整篇 Read 归档文件，也不要重跑原命令`
      : `关键结果通常在首尾`;
    const out = text.slice(0, HEAD) + `\n\n...[hook 截断：${midNote}]...\n\n` + text.slice(-TAIL);
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: out } }));
  } catch {}
  process.exit(0);
});
