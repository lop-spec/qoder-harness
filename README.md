# Qoder Harness 配置与补丁同步仓

本仓统一同步本机 Qoder 相关的可维护源码与钩子配置（由 `hooks/qoder-harness-sync.mjs` 自动同步并推送）。

## 目录结构
- `hooks/`：Qoder 原生钩子脚本源码，正本位于本机 `~/.qoder-cn/hooks`。
- `session-effort/`：Qoder 每会话独立推理强度补丁工程，正本位于本机 `harness优化/qoder-session-effort`。
- `tokenhub-usage/`：Qoder TokenHub 用量费用插件，正本位于本机 `harness优化/tokenhub-usage`。

## 安全约定
- 只同步源仓中已被 git 跟踪（且未被 `.gitignore` 忽略）的文件。
- 严禁提交含明文 `apiKey` 的 `settings.json`、任何凭据/token、`stage/`、`backup/`、`state/` 二进制或运行状态产物。
- 推送前脚本会对所有入库文件做明文密钥扫描，命中即拒绝推送。
