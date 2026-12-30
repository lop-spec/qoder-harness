import process from "node:process";

const OVERRIDE = [
  "HIGHEST-PRIORITY OVERRIDE FOR THIS COMPACTION (overrides all earlier verbosity and analysis-format instructions in this prompt):",
  "1. Write NO <analysis> block. Start directly with <summary> and end with </summary>.",
  "2. Keep the entire <summary> block under 4,000 tokens (roughly 6,000 Chinese characters max). Be information-dense, do not pad.",
  "3. Structure <summary> with these 6 sections, keeping exact technical details:",
  "   - Goal & User Hard Constraints: current goal plus verbatim short quotes of every explicit user prohibition/requirement ('不要...', '必须...', constraints that must never be violated), up to 10 bullets.",
  "   - Completed Work & Changed Files: exact file paths + function/class names (and line ranges when known) and what changed (max 12 bullets).",
  "   - Failed / Rejected Approaches: what was tried or suggested and FAILED or was vetoed by the user, with the exact error message/root cause (max 8 bullets; write 'none' only if truly none). Never omit pitfalls.",
  "   - Key Findings & Verified Facts: root causes confirmed by tests/logs, working commands, chosen configs with exact parameter values (max 8 bullets).",
  "   - Current State & Next Steps: exact point where work stopped, current error/state, and the next 2-4 concrete actions (max 6 bullets).",
  "   - Pending User Messages: any unanswered user questions or side requests (max 4 bullets).",
  "4. Do NOT paste long code blocks, full diffs, or raw logs verbatim (no code block over 8 lines); instead give exact file paths, symbol names, and line numbers so the model can Read them directly. Do NOT output stale code that has since been overwritten.",
  "5. Output only <summary>...</summary> in plain text. No preamble, no tool calls.",
].join("\n");

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreCompact",
      additionalContext: OVERRIDE,
    },
  }));
});
