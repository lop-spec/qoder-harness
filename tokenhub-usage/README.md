# TokenHub 用量

在 Qoder「更多」或会话右侧「应用」中打开，查看本机 TokenHub 的人民币费用和 Token 用量（按日、按周）。

- 费用：按本机会话记录中的实际 Token 用量 × TokenHub 官方单价估算，不再请求腾讯云账单、监控接口，也不需要 `thcli` 凭证。
- 数据来源：Qoder 会话转录（`~/.qoder-cn/projects/**/*.jsonl`）、Pi/Orca 会话（`~/.pi/agent/sessions/**/*.jsonl`，`provider` 以 `tokenhub` 开头）和 FreeHand 会话（`~/.freehand/sessions/*/log/journal.jsonl` 的 `model_call`）；同一请求去重。
- 单价（广州地域按量目录价，2026-12-31 经 `thcli models get` 核对，元/百万 tokens）：
  - `deepseek/deepseek-flash`（含别名 `deepseek-v4.1-flash-1214`）：高峰（北京时间工作日 9:00–12:00、14:00–18:00）输入 2 / 输出 8 / 缓存命中 0.04；其余时段及周末半价：1 / 4 / 0.02。
  - `kimi-k3.2-flash`：全天输入 2 / 输出 8 / 缓存命中 0.04（无峰谷差价，单价等于 DeepSeek 高峰价）。
  - `minimax-m4`：全天输入 5 / 输出 20 / 缓存命中 0.3；`minimax-m4-highspeed`：10 / 40 / 0.6；`hy4-flash`：0.5 / 2 / 0.02。
  - 费用 = 未缓存输入 × 输入价 + 缓存命中 × 缓存价 + 输出 × 输出价；输入含缓存命中，输出含思考 Token。
- 面板「按模型费用」展示各模型累计、今日、活跃日均费用与占比。
- 时间口径：Qoder 取转录写入时间，Pi 取请求开始时间；均为本机记录的近似，和腾讯云服务端接收时刻可能相差一次请求的耗时。
- 速度：首次扫描全部会话建立索引（数秒），之后每次打开或刷新只增量读取变化的文件，毫秒级返回并在右上角显示本次耗时。
- 索引：`%LOCALAPPDATA%\tokenhub-usage\local-index.json` 只保存消息 ID、时间、模型与 Token 数，不保存凭据或对话正文。
- 未包含：`pi --no-session` 等未写入会话文件的调用，以及未配置单价的模型（仅统计 Token 并提示）。
