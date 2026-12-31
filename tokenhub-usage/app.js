const panel = document.querySelector('#panel');
const status = document.querySelector('#status');
const errorLine = document.querySelector('#error');
const warningLine = document.querySelector('#warning');
const content = document.querySelector('#content');
const refresh = document.querySelector('#refresh');
const refreshIcon = document.querySelector('#refresh-icon');
const scopeLine = document.querySelector('#scope-line');
const settledBadge = document.querySelector('#settled-badge');
const settledText = document.querySelector('#settled-text');
const footer = document.querySelector('#footer');
const chart = document.querySelector('#chart');
const chartTip = document.querySelector('#chart-tip');
const chartRange = document.querySelector('#chart-range');
const chartPeak = document.querySelector('#chart-peak');
const chartHint = document.querySelector('#chart-hint');
const tableTitle = document.querySelector('#table-title');
const tableHint = document.querySelector('#table-hint');
const tableHead = document.querySelector('#table-head');
const tableBody = document.querySelector('#table-body');
const modelHead = document.querySelector('#model-head');
const modelBody = document.querySelector('#model-body');
const modelHint = document.querySelector('#model-hint');
const granularitySeg = document.querySelector('#granularity');
const metricSeg = document.querySelector('#metric');

const pending = new Map();
let sequence = 0;
let ready = false;
let closed = false;
let busy = false;
let context = {};
let snapshot = null;
let granularity = 'day';
let metric = 'cost';

const send = message => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function compactTokens(value) {
  const number = Number(value || 0);
  if (number >= 1e8) return `${(number / 1e8).toFixed(2)} 亿`;
  if (number >= 1e4) return `${(number / 1e4).toFixed(1)} 万`;
  return number.toLocaleString('zh-CN');
}

function exactTokens(value) {
  return Number(value || 0).toLocaleString('zh-CN');
}

function money(value) {
  return `¥${Number(value || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function weekday(date) {
  try { return new Date(`${date}T00:00:00+08:00`).toLocaleDateString('zh-CN', { weekday: 'short', timeZone: 'Asia/Shanghai' }); }
  catch { return ''; }
}

function shortDate(date) {
  return date.slice(5);
}

function shortDateSlash(date) {
  return date.slice(5).replace('-', '/');
}

function weekRange(week) {
  return `${shortDateSlash(week.start)}–${shortDateSlash(week.end)}`;
}

function setText(node, text) {
  node.textContent = text;
}

function formatRefreshTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
}

function renderKpis(data) {
  const today = data.todayStats || {};
  const week = data.thisWeek || {};
  document.querySelector('#kpi-today-cost').textContent = money(today.cost);
  document.querySelector('#kpi-today-cost-note').textContent = '按官方单价估算';
  const todayTokens = document.querySelector('#kpi-today-tokens');
  todayTokens.textContent = compactTokens(today.tokens);
  todayTokens.title = `${exactTokens(today.tokens)} Token`;
  document.querySelector('#kpi-today-tokens-note').textContent = '本地会话记录';
  document.querySelector('#kpi-week-cost').textContent = money(week.cost);
  document.querySelector('#kpi-week-cost-note').textContent = `${weekRange(week)} · 按官方单价估算`;
  const weekTokens = document.querySelector('#kpi-week-tokens');
  weekTokens.textContent = compactTokens(week.tokens);
  weekTokens.title = `${exactTokens(week.tokens)} Token`;
  document.querySelector('#kpi-week-tokens-note').textContent = `${weekRange(week)} · 周一起`;
}

function chartEntries(data) {
  if (granularity === 'day') {
    const source = (data.days || []).slice(-14);
    return source.map(day => ({
      key: day.date,
      label: shortDate(day.date),
      sub: day.date === data.today ? '今天' : weekday(day.date),
      value: metric === 'cost' ? day.cost : day.tokens,
      cost: day.cost,
      tokens: day.tokens,
      tipTitle: `${day.date} ${day.date === data.today ? '今天' : weekday(day.date)}`,
    }));
  }
  const source = (data.weeks || []).slice(-8);
  return source.map(week => {
    const current = week.start === data.thisWeek?.start;
    return {
      key: week.start,
      label: shortDateSlash(week.start),
      sub: current ? '本周' : `至 ${shortDateSlash(week.end)}`,
      value: metric === 'cost' ? week.cost : week.tokens,
      cost: week.cost,
      tokens: week.tokens,
      tipTitle: `${weekRange(week)}${current ? '（本周）' : ''}`,
    };
  });
}

function renderChart() {
  if (!snapshot) return;
  const entries = chartEntries(snapshot);
  const isCost = metric === 'cost';
  const hasValue = entries.some(entry => Number(entry.value) > 0);
  chart.classList.toggle('empty-chart', !entries.length || !hasValue);
  chart.replaceChildren();
  chartTip.classList.remove('show');
  if (!entries.length || !hasValue) {
    chart.textContent = '暂无用量数据';
    chartRange.textContent = '';
    chartPeak.textContent = '';
    return;
  }
  const maximum = Math.max(...entries.map(entry => Number(entry.value) || 0), 0);
  const bars = entries.map((entry, index) => {
    const column = element('div', 'bar-col');
    column.dataset.index = String(index);
    const track = element('div', 'bar-track');
    const bar = element('div', `bar${Number(entry.value) <= 0 ? ' zero' : ''}`);
    const height = maximum > 0 ? Math.max(Number(entry.value) > 0 ? 1.5 : 0, (Number(entry.value) / maximum) * 100) : 0;
    bar.style.height = `${height}%`;
    bar.style.background = isCost ? 'var(--accent)' : 'var(--accent-2)';
    track.append(bar);
    const label = element('span', 'bar-label');
    label.append(element('strong', '', entry.label), document.createTextNode(entry.sub));
    column.append(track, label);
    return column;
  });
  chart.append(...bars);
  const first = entries[0];
  const last = entries[entries.length - 1];
  if (granularity === 'day') {
    chartRange.textContent = `${first.label} 至 ${last.label} · 最近 ${entries.length} 天`;
  } else {
    const weeks = (snapshot.weeks || []).slice(-8);
    const rangeEnd = weeks.length ? weeks[weeks.length - 1].end : last.key;
    chartRange.textContent = `${shortDateSlash(first.key)}–${shortDateSlash(rangeEnd)} · 最近 ${entries.length} 周`;
  }
  chartPeak.textContent = `峰值 ${isCost ? money(maximum) : `${compactTokens(maximum)} Token`}`;
  chartHint.textContent = granularity === 'day' ? '按日查看费用与 Token' : '按周查看费用与 Token';
  chartMetaReset();
}

function chartMetaReset() {
  chartTip.classList.remove('show');
  chartTip.textContent = '';
}

function showTip(column) {
  if (!snapshot) return;
  const index = Number(column.dataset.index);
  const entry = chartEntries(snapshot)[index];
  if (!entry) return;
  chartTip.textContent = `${entry.tipTitle}\n费用 ${money(entry.cost)} · Token ${exactTokens(entry.tokens)}`;
  chartTip.classList.add('show');
  const wrap = chart.parentElement;
  const width = chartTip.offsetWidth || 180;
  const rawLeft = column.offsetLeft + column.offsetWidth / 2;
  const maxLeft = Math.max(width / 2, wrap.scrollWidth - width / 2);
  chartTip.style.left = `${Math.min(Math.max(width / 2, rawLeft), maxLeft)}px`;
}

function renderTable() {
  if (!snapshot) return;
  const isDay = granularity === 'day';
  tableTitle.textContent = isDay ? '按日明细' : '按周明细';
  const rows = isDay ? (snapshot.days || []).slice(-30).reverse() : (snapshot.weeks || []).slice(-12).reverse();
  tableHint.textContent = isDay ? `最近 ${rows.length} 天 · 费用为官方单价估算` : `最近 ${rows.length} 周 · 费用为官方单价估算`;
  const headers = isDay
    ? ['日期', '费用（估算）', '总 Token', '输入', '输出', '缓存命中']
    : ['周期', '费用（估算）', '总 Token', '输入', '输出', '缓存命中'];
  const headRow = element('tr');
  for (const header of headers) headRow.append(element('th', '', header));
  tableHead.replaceChildren(headRow);
  tableBody.replaceChildren();
  if (!rows.length) {
    const row = element('tr');
    const cell = element('td', 'empty-row', '暂无用量数据');
    cell.colSpan = headers.length;
    row.append(cell);
    tableBody.append(row);
    return;
  }
  const currentKey = isDay ? snapshot.today : snapshot.thisWeek?.start;
  for (const item of rows) {
    const row = element('tr', item.date === currentKey || item.start === currentKey ? 'current' : '');
    const first = element('td');
    if (isDay) {
      first.append(document.createTextNode(item.date));
      if (item.date === snapshot.today) first.append(element('span', 'tag', '今天'));
      const sub = weekday(item.date);
      if (sub) first.append(element('span', 'sub-label', sub));
    } else {
      first.append(document.createTextNode(weekRange(item)));
      if (item.start === snapshot.thisWeek?.start) first.append(element('span', 'tag', '本周'));
    }
    row.append(first);
    row.append(element('td', 'cost-cell', money(item.cost)));
    row.append(element('td', '', exactTokens(item.tokens)));
    row.append(element('td', '', exactTokens(item.input)));
    row.append(element('td', '', exactTokens(item.output)));
    row.append(element('td', '', exactTokens(item.cache)));
    tableBody.append(row);
  }
}

function renderModels(data) {
  const models = data.scope?.models || [];
  const totalCost = Number(data.totals?.cost || 0);
  modelHint.textContent = `${models.length} 个计费模型 · 日均 = 累计费用 ÷ 活跃天数（今日截至当前）`;
  const headers = ['模型（输入/输出/缓存单价）', '累计费用', '占比', '今日费用', '日均费用', '总 Token', '输入（含缓存）', '输出', '缓存命中', '请求数'];
  const headRow = element('tr');
  for (const header of headers) headRow.append(element('th', '', header));
  modelHead.replaceChildren(headRow);
  modelBody.replaceChildren();
  for (const item of models) {
    const row = element('tr');
    const first = element('td');
    first.append(element('div', 'cost-cell', item.id));
    if (item.priceNote) first.append(element('div', 'price-note', item.priceNote));
    row.append(first);
    row.append(element('td', 'cost-cell', money(item.cost)));
    row.append(element('td', '', totalCost > 0 ? `${((item.cost / totalCost) * 100).toFixed(1)}%` : '—'));
    row.append(element('td', '', money(item.todayCost)));
    row.append(element('td', '', money(item.dailyAvg)));
    row.append(element('td', '', exactTokens(item.tokens)));
    row.append(element('td', '', exactTokens(item.input)));
    row.append(element('td', '', exactTokens(item.output)));
    row.append(element('td', '', exactTokens(item.cache)));
    row.append(element('td', '', exactTokens(item.requests)));
    modelBody.append(row);
  }
}

function render(result) {
  const data = result?.structuredContent;
  if (result?.isError || !data || !Array.isArray(data.days)) {
    throw new Error(result?.content?.[0]?.text || '无法读取 TokenHub 用量，请重试。');
  }
  snapshot = data;
  const sources = data.scope?.sources || [];
  const sourceLabel = data.scope?.label || sources.map(source => source.name).join(' + ') || '本机';
  const models = data.scope?.models || [];
  const totalText = `${money(data.totals?.cost)} · ${compactTokens(data.totals?.tokens)} Token`;
  scopeLine.textContent = `本机用量（${sourceLabel}） · 累计 ${totalText}`;
  scopeLine.title = `${sources.map(source => `${source.name} ${money(source.cost)} / ${exactTokens(source.tokens)} Token / ${exactTokens(source.requests)} 次`).join('；')}${models.length ? `；模型：${models.map(model => model.id).join('、')}` : ''}`;
  settledBadge.classList.toggle('warn', Boolean(data.warning));
  const elapsed = Number(data.elapsedMs);
  settledText.textContent = Number.isFinite(elapsed) ? `本地计算 ${elapsed} ms` : '本地实时';
  settledBadge.title = '每次打开或刷新都从本机会话记录增量计算，不调用腾讯云接口';
  if (data.warning) {
    warningLine.textContent = data.warning;
    warningLine.hidden = false;
  } else {
    warningLine.hidden = true;
  }
  renderKpis(data);
  renderModels(data);
  renderChart();
  renderTable();
  const refreshed = formatRefreshTime(data.generatedAt);
  footer.textContent = `口径：费用按本机会话记录的实际 Token 用量 × TokenHub 官方单价（元/百万 tokens：输入/输出/缓存命中）估算，不是腾讯云账单。DeepSeek 工作日 9–12、14–18 高峰 2/8/0.04，其余时段及周末闲时半价 1/4/0.02（1214 别名合并计入）；Kimi K3.2 Flash 全天 2/8/0.04；MiniMax-M4 全天 5/20/0.3。数据来自 ${sourceLabel} 会话，同一请求只计一次，输入含缓存命中；共 ${exactTokens(data.totals?.requests)} 次请求。${refreshed ? `刷新于 ${refreshed}${Number.isFinite(elapsed) ? `，本地计算 ${elapsed} ms` : ''}。` : ''}`;
  errorLine.hidden = true;
  status.hidden = true;
  content.hidden = false;
}

function showError(message) {
  errorLine.textContent = message;
  errorLine.hidden = false;
  status.hidden = true;
}

function showStatus(message) {
  status.textContent = message;
  status.hidden = false;
  errorLine.hidden = true;
}

function controls() {
  const locked = closed || !ready || busy;
  refresh.disabled = locked;
  refreshIcon.classList.toggle('spin', busy);
}

let lastHeight = 0;
function size() {
  if (closed || context.displayMode !== 'inline') return;
  const height = Math.ceil(panel.getBoundingClientRect().height);
  if (height === lastHeight) return;
  lastHeight = height;
  send({ method: 'ui/notifications/size-changed', params: { height } });
}

function hostContext(value) {
  context = { ...context, ...value };
  if (['light', 'dark'].includes(context.theme)) document.documentElement.dataset.theme = context.theme;
  size();
}

function request(method, params, timeoutMs = 360_000) {
  if (closed || pending.size >= 8) return Promise.reject(new Error('用量页面已关闭，请重新打开。'));
  const id = `tokenhub-usage-${++sequence}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('用量读取未确认，请刷新重试。'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try { send({ id, method, params }); }
    catch {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error('无法连接 Qoder，请重新打开页面。'));
    }
  });
}

function receive(event) {
  if (event.source !== window.parent || closed) return;
  const message = event.data;
  if (!message || message.jsonrpc !== '2.0' || typeof message !== 'object') return;
  if (!message.method && pending.has(message.id)) {
    const task = pending.get(message.id);
    if (!('error' in message) && !('result' in message)) return;
    pending.delete(message.id);
    clearTimeout(task.timer);
    if (message.error) task.reject(new Error('Qoder 未能完成请求，请刷新重试。'));
    else task.resolve(message.result);
    return;
  }
  if (message.method === 'ui/notifications/tool-result') {
    try { render(message.params); }
    catch (error) { showError(error.message); }
    controls();
    size();
  } else if (message.method === 'ui/notifications/host-context-changed') {
    hostContext(message.params ?? {});
  } else if (message.method === 'ui/notifications/tool-cancelled') {
    showStatus('已取消读取，可点击右上角刷新。');
  } else if (message.id !== undefined) {
    if (message.method === 'ping') send({ id: message.id, result: {} });
    else if (message.method === 'ui/resource-teardown') {
      send({ id: message.id, result: {} });
      dispose();
    } else send({ id: message.id, error: { code: -32601, message: 'Method not supported' } });
  }
}

async function act(name, args) {
  if (!ready || busy || closed) return;
  busy = true;
  controls();
  try {
    const result = await request('tools/call', { name, arguments: args });
    if (!closed) render(result);
  } catch (error) {
    if (!closed) showError(error.message);
  } finally {
    busy = false;
    controls();
    size();
  }
}

function dispose() {
  if (closed) return;
  closed = true;
  for (const task of pending.values()) { clearTimeout(task.timer); task.reject(new Error('用量页面已关闭。')); }
  pending.clear();
  window.removeEventListener('message', receive);
  window.removeEventListener('resize', size);
  window.removeEventListener('pagehide', dispose);
  refresh.removeEventListener('click', onRefresh);
  granularitySeg.removeEventListener('click', onGranularityClick);
  metricSeg.removeEventListener('click', onMetricClick);
  chart.removeEventListener('mouseover', onChartOver);
  chart.removeEventListener('mouseout', onChartOut);
  controls();
}

const onRefresh = () => { void act('refresh_tokenhub_usage', {}); };
const onGranularityClick = event => {
  const button = event.target.closest?.('button[data-value]');
  if (!button) return;
  granularity = button.dataset.value === 'week' ? 'week' : 'day';
  for (const item of granularitySeg.querySelectorAll('button[data-value]')) item.classList.toggle('active', item === button);
  renderChart();
  renderTable();
};
const onMetricClick = event => {
  const button = event.target.closest?.('button[data-value]');
  if (!button) return;
  metric = button.dataset.value === 'tokens' ? 'tokens' : 'cost';
  for (const item of metricSeg.querySelectorAll('button[data-value]')) item.classList.toggle('active', item === button);
  renderChart();
};
const onChartOver = event => {
  const column = event.target.closest?.('.bar-col');
  if (column) showTip(column);
};
const onChartOut = event => {
  const column = event.target.closest?.('.bar-col');
  if (column && !column.contains(event.relatedTarget)) chartMetaReset();
};

window.addEventListener('message', receive);
window.addEventListener('resize', size);
window.addEventListener('pagehide', dispose);
refresh.addEventListener('click', onRefresh);
granularitySeg.addEventListener('click', onGranularityClick);
metricSeg.addEventListener('click', onMetricClick);
chart.addEventListener('mouseover', onChartOver);
chart.addEventListener('mouseout', onChartOut);

if (window.parent === window) {
  showStatus('请在 Qoder 中打开本插件；直接打开 HTML 不会连接宿主。');
} else {
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'tokenhub-usage', version: '0.1.1' },
    appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
  }).then(result => {
    if (closed) return;
    if (result?.protocolVersion !== '2026-01-26') throw new Error('Qoder 宿主协议版本不匹配，请更新客户端。');
    ready = Boolean(result.hostCapabilities?.serverTools);
    hostContext(result.hostContext ?? {});
    send({ method: 'ui/notifications/initialized', params: {} });
    controls();
    if (!ready) showStatus('当前宿主不支持页面内工具调用，用量为只读展示。');
  }).catch(error => { if (!closed) showError(error.message); });
}
