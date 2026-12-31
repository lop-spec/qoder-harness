import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';

const version = '0.1.1';
const resourceUri = 'ui://tokenhub-usage/main.html';
const workspaceResourceUri = 'ui://tokenhub-usage/workspace.html';
const pageScript = (await readFile(new URL('./app.js', import.meta.url), 'utf8')).replaceAll('</script', '<\\/script');
const html = (await readFile(new URL('./app.html', import.meta.url), 'utf8')).replace('/* APP_SCRIPT */', () => pageScript);

const SH_OFFSET = 8 * 3600_000;
const localIso = ms => new Date(ms + SH_OFFSET).toISOString().slice(0, 19);
const dateKey = ms => localIso(ms).slice(0, 10);

function addDays(date, amount) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day) + amount * 86400_000).toISOString().slice(0, 10);
}

function weekStart(date) {
  const [year, month, day] = date.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day);
  const weekday = new Date(utc).getUTCDay();
  return new Date(utc - ((weekday + 6) % 7) * 86400_000).toISOString().slice(0, 10);
}

function dateSeries(start, end) {
  const list = [];
  for (let date = start; date <= end; date = addDays(date, 1)) list.push(date);
  return list;
}

function roundCost(value) {
  return Number(Number(value || 0).toFixed(6));
}

// TokenHub 广州地域按量目录价，单位：元/百万 tokens（2026-12-31 thcli models get 核对）。
const PRICING = {
  'deepseek/deepseek-flash': {
    peak: { input: 2, cache: 0.04, output: 8 },
    offPeak: { input: 1, cache: 0.02, output: 4 },
  },
  'kimi-k3.2-flash': {
    flat: { input: 2, cache: 0.04, output: 8 },
  },
  'minimax-m4': {
    flat: { input: 5, cache: 0.3, output: 20 },
  },
  'minimax-m4-highspeed': {
    flat: { input: 10, cache: 0.6, output: 40 },
  },
  'hy4-flash': {
    flat: { input: 0.5, cache: 0.02, output: 2 },
  },
};
const ALIASES = { 'deepseek-v4.1-flash-1214': 'deepseek/deepseek-flash' };
function canonicalModel(raw) {
  const value = String(raw || '');
  if (ALIASES[value]) return ALIASES[value];
  if (PRICING[value]) return value;
  const slash = value.indexOf('/');
  if (slash >= 0) {
    const tail = value.slice(slash + 1);
    if (ALIASES[tail]) return ALIASES[tail];
    if (PRICING[tail]) return tail;
  }
  return value;
}
const MODEL_PRICE_NOTES = {
  'deepseek/deepseek-flash': '高峰 2/8/0.04 · 闲时半价 1/4/0.02',
  'kimi-k3.2-flash': '全天 2/8/0.04（输入/输出/缓存）',
  'minimax-m4': '全天 5/20/0.3',
  'minimax-m4-highspeed': '全天 10/40/0.6',
  'hy4-flash': '全天 0.5/2/0.02',
};

const hourCache = new Map();
function hourInfo(ts) {
  const hour = Math.floor((ts + SH_OFFSET) / 3600_000);
  let info = hourCache.get(hour);
  if (!info) {
    const date = new Date(hour * 3600_000);
    const weekday = date.getUTCDay();
    const hourOfDay = date.getUTCHours();
    info = {
      date: date.toISOString().slice(0, 10),
      peak: weekday >= 1 && weekday <= 5 && ((hourOfDay >= 9 && hourOfDay < 12) || (hourOfDay >= 14 && hourOfDay < 18)),
    };
    hourCache.set(hour, info);
  }
  return info;
}

const qoderConfigDir = process.env.QODERCN_CONFIG_DIR || process.env.QODER_CONFIG_DIR || path.join(os.homedir(), '.qoder-cn');
const cacheDir = path.resolve(process.env.TOKENHUB_USAGE_CACHE_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'tokenhub-usage'));
const indexFile = path.join(cacheDir, 'local-index.json');
const INDEX_VERSION = 2;
const SOURCES = [
  { id: 'qoder', name: 'Qoder', dir: path.resolve(process.env.TOKENHUB_USAGE_QODER_DIR || path.join(qoderConfigDir, 'projects')) },
  { id: 'pi', name: 'Pi/Orca', dir: path.resolve(process.env.TOKENHUB_USAGE_PI_DIR || path.join(os.homedir(), '.pi', 'agent', 'sessions')) },
  { id: 'freehand', name: 'FreeHand', dir: path.resolve(process.env.TOKENHUB_USAGE_FREEHAND_DIR || path.join(os.homedir(), '.freehand', 'sessions')) },
];
const SOURCE_NAMES = Object.fromEntries(SOURCES.map(source => [source.id, source.name]));

async function listFreehandJournals(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const files = entries.filter(entry => entry.isDirectory()).map(entry => path.join(root, entry.name, 'log', 'journal.jsonl'));
    const stats = await Promise.all(files.map(file => stat(file).catch(() => null)));
    return files.filter((_, i) => stats[i]);
  } catch {
    return [];
  }
}

async function listSourceFiles(source) {
  return source.id === 'freehand' ? listFreehandJournals(source.dir) : listJsonl(source.dir);
}

async function listJsonl(root) {
  const files = [];
  let dirs = [root];
  while (dirs.length) {
    const listings = await Promise.all(dirs.map(async dir => {
      try { return await readdir(dir, { withFileTypes: true }); } catch { return []; }
    }));
    const next = [];
    listings.forEach((entries, index) => {
      const dir = dirs[index];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) next.push(full);
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(full);
      }
    });
    dirs = next;
  }
  return files.sort();
}

const USAGE_MARK = Buffer.from('"usage"');
const CALL_MARK = Buffer.from('"model_call"');
const toTokens = value => {
  const number = Number(value || 0);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

function qoderRecord(obj) {
  if (obj?.type !== 'assistant') return null;
  const message = obj.message;
  const usage = message?.usage;
  if (!message || !usage || message.role !== 'assistant') return null;
  const model = canonicalModel(message.model);
  if (!PRICING[model]) return null;
  const input = toTokens(usage.input_tokens);
  const cache = Math.min(input, toTokens(usage.cache_read_input_tokens));
  const output = toTokens(usage.output_tokens);
  if (!input && !cache && !output) return null;
  const ts = Date.parse(obj.timestamp || '');
  if (!Number.isFinite(ts)) return null;
  const id = `q:${message.id || usage.request_id || `${obj.sessionId || ''}:${obj.uuid || ''}`}`;
  return [id, ts, model, input - cache, cache, output];
}

function piRecord(obj) {
  const message = obj?.message;
  const usage = message?.usage;
  if (!message || !usage || message.role !== 'assistant') return null;
  if (!String(message.provider || '').startsWith('tokenhub')) return null;
  const model = canonicalModel(message.model);
  if (!PRICING[model]) return null;
  const input = toTokens(usage.input) + toTokens(usage.cacheWrite) + toTokens(usage.cacheWrite1h);
  const cache = toTokens(usage.cacheRead);
  const output = toTokens(usage.output);
  if (!input && !cache && !output) return null;
  const rawTs = Number(message.timestamp);
  const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.parse(obj.timestamp || '');
  if (!Number.isFinite(ts)) return null;
  const id = `p:${message.responseId || obj.id || `${model}:${ts}`}`;
  return [id, ts, model, input, cache, output];
}

function freehandRecord(sid, obj) {
  if (obj?.kind !== 'model_call') return null;
  const model = canonicalModel(obj.request_model || obj.model);
  if (!PRICING[model]) return null;
  const input = toTokens(obj.input_tokens);
  const cache = Math.min(input, toTokens(obj.cached_tokens));
  const output = toTokens(obj.output_tokens);
  if (!input && !cache && !output) return null;
  const seconds = Number(obj.ts);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const ts = Math.round(seconds * 1000);
  const id = `f:${sid}:${obj.ts}:${obj.request ?? obj.turn}`;
  return [id, ts, model, input - cache, cache, output];
}

function parseRecords(buffer, source, sid = '') {
  const records = [];
  const mark = source === 'freehand' ? CALL_MARK : USAGE_MARK;
  let start = 0;
  let newline;
  while ((newline = buffer.indexOf(10, start)) !== -1) {
    const line = buffer.subarray(start, newline);
    start = newline + 1;
    if (line.length < 16 || !line.includes(mark)) continue;
    let obj;
    try { obj = JSON.parse(line.toString('utf8')); } catch { continue; }
    const record = source === 'qoder' ? qoderRecord(obj) : source === 'pi' ? piRecord(obj) : freehandRecord(sid, obj);
    if (record) records.push(record);
  }
  return { records, consumed: start };
}

function readRange(file, start, length) {
  if (length <= 0) return Buffer.alloc(0);
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(length);
    let total = 0;
    while (total < length) {
      const count = readSync(fd, buffer, total, length - total, start + total);
      if (!count) break;
      total += count;
    }
    return total === length ? buffer : buffer.subarray(0, total);
  } finally {
    closeSync(fd);
  }
}

function headHash(file, size) {
  const buffer = size <= 4096 ? readFileSync(file) : readRange(file, 0, 4096);
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

function scanFile(file, source, previous, info) {
  const sid = source === 'freehand' ? path.basename(path.dirname(path.dirname(file))) : '';
  if (previous && previous.size === info.size && previous.mtimeMs === info.mtimeMs) return previous;
  if (previous && info.size === previous.size) {
    if (headHash(file, info.size) === previous.head) return { ...previous, mtimeMs: info.mtimeMs };
  }
  if (previous && previous.source === source && info.size > previous.offset) {
    const buffer = readRange(file, 0, Math.min(4096, info.size));
    const head = crypto.createHash('sha1').update(buffer).digest('hex');
    if (head === previous.head) {
      const tail = readRange(file, previous.offset, info.size - previous.offset);
      const { records, consumed } = parseRecords(tail, source, sid);
      const merged = records.length ? previous.records.concat(records) : previous.records;
      return { source, size: info.size, mtimeMs: info.mtimeMs, offset: previous.offset + consumed, head: previous.head, records: merged };
    }
  }
  const buffer = readFileSync(file);
  const { records, consumed } = parseRecords(buffer, source, sid);
  const head = crypto.createHash('sha1').update(buffer.subarray(0, Math.min(4096, buffer.length))).digest('hex');
  return { source, size: info.size, mtimeMs: info.mtimeMs, offset: consumed, head, records };
}

function loadIndex() {
  try {
    const data = JSON.parse(readFileSync(indexFile, 'utf8'));
    if (data?.version === INDEX_VERSION && data.files && typeof data.files === 'object' && !Array.isArray(data.files)) return data;
  } catch { /* 首次运行或索引不可用时重建。 */ }
  return { version: INDEX_VERSION, files: {} };
}

function saveIndex(index) {
  try {
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const temp = `${indexFile}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(index), { mode: 0o600 });
    renameSync(temp, indexFile);
  } catch { /* 本地索引写入失败不影响本次展示。 */ }
}

let cachedIndex = null;

async function refreshIndex() {
  const index = cachedIndex || loadIndex();
  cachedIndex = index;
  let dirty = false;
  const present = new Set();
  for (const source of SOURCES) {
    const files = await listSourceFiles(source);
    const stats = await Promise.all(files.map(file => stat(file).catch(() => null)));
    for (let indexFile = 0; indexFile < files.length; indexFile += 1) {
      const file = files[indexFile];
      const info = stats[indexFile];
      const previous = index.files[file];
      if (!info) {
        if (previous) { delete index.files[file]; dirty = true; }
        continue;
      }
      present.add(file);
      if (previous && previous.source === source.id && previous.size === info.size && previous.mtimeMs === info.mtimeMs) continue;
      try {
        index.files[file] = scanFile(file, source.id, previous, info);
        dirty = true;
      } catch {
        if (previous) { delete index.files[file]; dirty = true; }
      }
    }
  }
  for (const file of Object.keys(index.files)) {
    if (!present.has(file)) { delete index.files[file]; dirty = true; }
  }
  if (dirty) saveIndex(index);
  return index;
}

function emptyStats() {
  return { cost: 0, tokens: 0, input: 0, output: 0, cache: 0, requests: 0 };
}

function addStats(stats, cost, tokens, input, output, cache) {
  stats.cost += cost;
  stats.tokens += tokens;
  stats.input += input;
  stats.output += output;
  stats.cache += cache;
  stats.requests += 1;
}

function buildDashboard(index, generatedAt) {
  const now = generatedAt;
  const today = dateKey(now);
  const seen = new Set();
  const dayMap = new Map();
  const sourceMap = new Map();
  const modelMap = new Map();
  const modelDays = new Map();
  const modelToday = new Map();
  const unpriced = new Map();
  const total = emptyStats();
  let periodStart = null;
  for (const file of Object.keys(index.files).sort()) {
    const entry = index.files[file];
    for (const [id, ts, model, uncached, cache, output] of entry.records) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (!Number.isFinite(ts)) continue;
      const info = hourInfo(ts);
      const date = info.date;
      if (!periodStart || date < periodStart) periodStart = date;
      const input = uncached + cache;
      const tokens = input + output;
      const price = PRICING[model];
      const rate = price ? price.flat || (info.peak ? price.peak : price.offPeak) : null;
      const cost = rate ? (uncached * rate.input + cache * rate.cache + output * rate.output) / 1e6 : 0;
      if (!rate) unpriced.set(model, (unpriced.get(model) || 0) + 1);
      let day = dayMap.get(date);
      if (!day) { day = emptyStats(); dayMap.set(date, day); }
      addStats(day, cost, tokens, input, output, cache);
      addStats(total, cost, tokens, input, output, cache);
      let source = sourceMap.get(entry.source);
      if (!source) { source = { id: entry.source, name: SOURCE_NAMES[entry.source] || entry.source, ...emptyStats() }; sourceMap.set(entry.source, source); }
      addStats(source, cost, tokens, input, output, cache);
      let modelStat = modelMap.get(model);
      if (!modelStat) { modelStat = { id: model, ...emptyStats() }; modelMap.set(model, modelStat); modelDays.set(model, new Set()); modelToday.set(model, 0); }
      addStats(modelStat, cost, tokens, input, output, cache);
      modelDays.get(model).add(date);
      if (date === today) modelToday.set(model, modelToday.get(model) + cost);
    }
  }
  const startDate = periodStart || today;
  const days = dateSeries(startDate, today).map(date => {
    const day = dayMap.get(date) || emptyStats();
    return { date, cost: roundCost(day.cost), tokens: day.tokens, input: day.input, output: day.output, cache: day.cache };
  });
  const weekMap = new Map();
  for (const day of days) {
    const start = weekStart(day.date);
    const week = weekMap.get(start) || { start, end: addDays(start, 6), cost: 0, tokens: 0, input: 0, output: 0, cache: 0 };
    week.cost += day.cost;
    week.tokens += day.tokens;
    week.input += day.input;
    week.output += day.output;
    week.cache += day.cache;
    weekMap.set(start, week);
  }
  const weeks = [...weekMap.values()].sort((a, b) => a.start.localeCompare(b.start)).map(week => ({ ...week, cost: roundCost(week.cost) }));
  const totals = { cost: roundCost(total.cost), tokens: total.tokens, input: total.input, output: total.output, cache: total.cache, requests: total.requests };
  const todayStats = days.find(day => day.date === today) || { date: today, cost: 0, tokens: 0, input: 0, output: 0, cache: 0 };
  const currentWeekStart = weekStart(today);
  const thisWeek = weeks.find(week => week.start === currentWeekStart) || { start: currentWeekStart, end: addDays(currentWeekStart, 6), cost: 0, tokens: 0, input: 0, output: 0, cache: 0 };
  const roundStat = stat => ({ ...stat, cost: roundCost(stat.cost) });
  const sources = SOURCES.map(source => sourceMap.get(source.id)).filter(Boolean).map(roundStat);
  const models = [...modelMap.values()].sort((a, b) => b.cost - a.cost || a.id.localeCompare(b.id)).map(stat => {
    const activeDays = modelDays.get(stat.id)?.size || 0;
    return {
      ...roundStat(stat),
      activeDays,
      dailyAvg: activeDays ? roundCost(stat.cost / activeDays) : 0,
      todayCost: roundCost(modelToday.get(stat.id) || 0),
      priceNote: MODEL_PRICE_NOTES[stat.id] || '',
    };
  });
  const warnings = [];
  if (unpriced.size) {
    warnings.push(`未配置单价的 TokenHub 模型仅统计 Token、不计费用：${[...unpriced.entries()].map(([model, count]) => `${model}（${count} 次）`).join('、')}`);
  }
  return {
    ok: true,
    scope: {
      label: sources.map(source => source.name).join(' + ') || '本机',
      sources,
      models,
    },
    generatedAt: new Date(generatedAt).toISOString(),
    elapsedMs: 0,
    timezone: 'Asia/Shanghai',
    periodStart: startDate,
    today,
    totals,
    todayStats,
    thisWeek,
    days,
    weeks,
    warning: warnings.join('；') || null,
    live: true,
  };
}

let inFlight = null;
function readDashboard() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const started = performance.now();
    const index = await refreshIndex();
    const data = buildDashboard(index, Date.now());
    data.elapsedMs = Number((performance.now() - started).toFixed(1));
    return data;
  })().finally(() => { inFlight = null; });
  return inFlight;
}

const money = value => `¥${Number(value || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const tokenText = value => Number(value || 0).toLocaleString('zh-CN');
function summaryText(data) {
  const lines = [
    `TokenHub 本机用量（${data.scope.label}）`,
    `累计 ${money(data.totals.cost)} · ${tokenText(data.totals.tokens)} tokens · ${tokenText(data.totals.requests)} 次请求`,
    `今日 ${money(data.todayStats.cost)} · ${tokenText(data.todayStats.tokens)} tokens`,
    `本周 ${money(data.thisWeek.cost)} · ${tokenText(data.thisWeek.tokens)} tokens`,
    ...data.scope.models.map(m => `${m.id}：累计 ${money(m.cost)}，今日 ${money(m.todayCost)}，日均 ${money(m.dailyAvg)}（${m.activeDays} 个活跃天）`),
    `费用按本机会话用量 × TokenHub 官方单价估算（DeepSeek 含高峰/闲时，Kimi K3.2 Flash 全天 2/8/0.04），本地计算耗时 ${data.elapsedMs} ms。`,
  ];
  if (data.warning) lines.push(data.warning);
  return lines.join('\n');
}

const emptySchema = { type: 'object', properties: {}, additionalProperties: false };
const tools = [
  {
    name: 'open_tokenhub_usage_global',
    title: '用量总览',
    description: '从导航打开 TokenHub 本机费用与 Token 用量面板。',
    inputSchema: emptySchema,
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: workspaceResourceUri, visibility: ['app'] }, 'qoder/ui': { entrypoints: [{ type: 'global' }] } },
  },
  {
    name: 'open_tokenhub_usage_thread',
    title: '会话用量',
    description: '在当前会话旁打开 TokenHub 本机费用与 Token 用量面板。',
    inputSchema: emptySchema,
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: workspaceResourceUri, visibility: ['app'] }, 'qoder/ui': { entrypoints: [{ type: 'thread' }] } },
  },
  {
    name: 'refresh_tokenhub_usage',
    title: '刷新用量',
    description: '从本机会话记录增量重算 TokenHub 费用与 Token 用量并返回最新快照，仅供面板调用。',
    inputSchema: emptySchema,
    annotations: { readOnlyHint: true },
    _meta: { ui: { visibility: ['app'] } },
  },
];
let offersApps = false;
const reply = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

async function handle(request) {
  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    reply({ id: null, error: { code: -32600, message: 'Invalid request' } }); return;
  }
  if (request.id === undefined) return;
  if (typeof request.id !== 'string' && typeof request.id !== 'number') {
    reply({ id: null, error: { code: -32600, message: 'Invalid request identifier' } }); return;
  }
  const { id, method, params = {} } = request;
  const fail = (code, message) => reply({ id, error: { code, message } });
  if (!params || typeof params !== 'object' || Array.isArray(params)) { fail(-32602, 'Parameters must be an object'); return; }
  switch (method) {
    case 'initialize': {
      const mimeTypes = params.capabilities?.extensions?.['io.modelcontextprotocol/ui']?.mimeTypes;
      offersApps = Array.isArray(mimeTypes) && mimeTypes.includes('text/html;profile=mcp-app');
      reply({ id, result: {
        protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(params.protocolVersion) ? params.protocolVersion : '2025-11-25',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'tokenhub-usage', version },
      } });
      return;
    }
    case 'ping': reply({ id, result: {} }); return;
    case 'tools/list': reply({ id, result: { tools: offersApps ? tools : [] } }); return;
    case 'resources/list':
      reply({ id, result: { resources: [resourceUri, workspaceResourceUri].map(uri => ({ uri, name: 'TokenHub 用量', mimeType: 'text/html;profile=mcp-app' })) } });
      return;
    case 'resources/read':
      if (params.uri !== resourceUri && params.uri !== workspaceResourceUri) { fail(-32602, 'Resource not found'); return; }
      reply({ id, result: { contents: [{
        uri: params.uri,
        mimeType: 'text/html;profile=mcp-app',
        text: html,
        _meta: { 'qoder/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: params.uri === resourceUri ? 'inline' : 'fullscreen' } },
      }] } });
      return;
    case 'tools/call': {
      const args = params.arguments ?? {};
      if (!args || typeof args !== 'object' || Array.isArray(args)) { fail(-32602, 'Tool arguments must be an object'); return; }
      const entryNames = ['open_tokenhub_usage_global', 'open_tokenhub_usage_thread', 'refresh_tokenhub_usage'];
      const valid = offersApps && entryNames.includes(params.name) && Object.keys(args).length === 0;
      if (!valid) { reply({ id, result: { isError: true, content: [{ type: 'text', text: '未知工具或参数无效' }] } }); return; }
      try {
        const data = await readDashboard();
        reply({ id, result: { content: [{ type: 'text', text: summaryText(data) }], structuredContent: data } });
      } catch (error) {
        reply({ id, result: { isError: true, content: [{ type: 'text', text: String(error?.message || error) }] } });
      }
      return;
    }
    default: fail(-32601, 'Method not supported');
  }
}

const maxLineBytes = 64 * 1024;
let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  let end;
  while ((end = buffer.indexOf(10)) !== -1) {
    const line = buffer.subarray(0, end);
    buffer = buffer.subarray(end + 1);
    if (line.length > maxLineBytes) { process.stderr.write('Request exceeds the line budget\n'); process.exit(1); }
    if (!line.toString('utf8').trim()) continue;
    try { void handle(JSON.parse(line.toString('utf8'))); }
    catch { reply({ id: null, error: { code: -32700, message: 'Invalid JSON' } }); }
  }
  if (buffer.length > maxLineBytes) { process.stderr.write('Request exceeds the line budget\n'); process.exit(1); }
});
