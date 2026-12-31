const axios = require('axios');
const {
  getSetting,
  getPingTargets,
  addPingTarget,
  removePingTarget,
  recordPingHistory,
  getPingHistory,
} = require('../database/db');
const { validateExternalUrl } = require('./security');

let timer = null;
let startedAt = Date.now();
let nextPingAt = null;
let totalPings = 0;
let successCount = 0;
let lastPingAt = null;
let runningNow = false;

async function pingSingleTarget(target) {
  const validation = validateExternalUrl(target.url);
  if (!validation.valid) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      targetId: target.id,
      label: target.label || target.url,
      url: target.url,
      ok: false,
      statusCode: 0,
      latencyMs: 0,
      error: validation.error,
      checkedAt: new Date().toISOString(),
    };
    totalPings++;
    lastPingAt = entry.checkedAt;
    recordPingHistory(entry);
    return entry;
  }

  const start = Date.now();
  try {
    const res = await axios.get(validation.url, {
      timeout: 12000,
      maxRedirects: 2,
      validateStatus: () => true,
      headers: { 'User-Agent': 'Tanza-MD-KeepAlive/1.0' },
    });
    const latencyMs = Date.now() - start;
    const ok = res.status >= 200 && res.status < 400;
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      targetId: target.id,
      label: target.label || validation.hostname,
      url: validation.url,
      ok,
      statusCode: res.status,
      latencyMs,
      error: ok ? '' : `HTTP ${res.status}`,
      checkedAt: new Date().toISOString(),
    };
    target.lastStatus = res.status;
    target.lastLatencyMs = latencyMs;
    target.lastOk = ok;
    target.lastCheckedAt = entry.checkedAt;

    totalPings++;
    if (ok) successCount++;
    lastPingAt = entry.checkedAt;
    recordPingHistory(entry);
    return entry;
  } catch (err) {
    const latencyMs = Date.now() - start;
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      targetId: target.id,
      label: target.label || validation.hostname,
      url: validation.url,
      ok: false,
      statusCode: 0,
      latencyMs,
      error: err.code || err.message || 'Request failed',
      checkedAt: new Date().toISOString(),
    };
    target.lastStatus = 0;
    target.lastLatencyMs = latencyMs;
    target.lastOk = false;
    target.lastCheckedAt = entry.checkedAt;

    totalPings++;
    lastPingAt = entry.checkedAt;
    recordPingHistory(entry);
    return entry;
  }
}

async function runKeepAliveCycle() {
  if (runningNow) return [];
  runningNow = true;
  try {
    const targets = getPingTargets();
    const results = [];

    // Always record internal self-heartbeat
    const selfEntry = {
      id: `${Date.now()}-self`,
      targetId: 'self',
      label: 'Tanza-MD Server (Internal)',
      url: 'internal://health',
      ok: true,
      statusCode: 200,
      latencyMs: 1,
      error: '',
      checkedAt: new Date().toISOString(),
    };
    totalPings++;
    successCount++;
    lastPingAt = selfEntry.checkedAt;
    recordPingHistory(selfEntry);
    results.push(selfEntry);

    for (const target of targets) {
      if (target.enabled === false) continue;
      const result = await pingSingleTarget(target);
      results.push(result);
    }

    const settings = await getSetting('global');
    const interval = Math.max(60000, Number(settings.pingIntervalMs) || 240000);
    nextPingAt = new Date(Date.now() + interval).toISOString();
    return results;
  } finally {
    runningNow = false;
  }
}

let activePrimaryUrl = '';

function normalizeHealthUrl(rawUrl) {
  const check = validateExternalUrl(rawUrl);
  if (!check.valid) return '';
  try {
    const parsed = new URL(check.url);
    if (!parsed.pathname || parsed.pathname === '/') {
      parsed.pathname = '/api/health';
    }
    return parsed.toString();
  } catch {
    return check.url;
  }
}

function ensurePrimaryTarget(rawUrl) {
  const healthUrl = normalizeHealthUrl(rawUrl);
  if (!healthUrl) return null;
  if (activePrimaryUrl === healthUrl) {
    const existing = getPingTargets().find((t) => t.id === 'primary-deploy');
    if (existing) return existing;
  }
  activePrimaryUrl = healthUrl;
  return addPingTarget({
    id: 'primary-deploy',
    label: 'Auto Keep-Alive (/api/health)',
    url: healthUrl,
    enabled: true,
    lastStatus: null,
    lastLatencyMs: null,
    lastOk: null,
    lastCheckedAt: null,
  });
}

function getActivePrimaryUrl() {
  return activePrimaryUrl;
}

async function startPinger(initialUrl = '') {
  const settings = await getSetting('global');
  const candidate = settings.deployedUrl || initialUrl || '';
  if (candidate) {
    ensurePrimaryTarget(candidate);
  }

  const interval = Math.max(60000, Number(settings.pingIntervalMs) || 180000);
  if (timer) clearInterval(timer);

  nextPingAt = new Date(Date.now() + interval).toISOString();
  timer = setInterval(() => {
    runKeepAliveCycle().catch((err) => console.warn('Keep-alive cycle error:', err.message));
  }, interval);

  // Initial heartbeat
  runKeepAliveCycle().catch(() => {});
}

async function reschedulePinger(intervalMs) {
  const safeInterval = Math.max(60000, Math.min(3600000, Number(intervalMs) || 180000));
  if (timer) clearInterval(timer);
  nextPingAt = new Date(Date.now() + safeInterval).toISOString();
  timer = setInterval(() => {
    runKeepAliveCycle().catch((err) => console.warn('Keep-alive cycle error:', err.message));
  }, safeInterval);
  return safeInterval;
}

function getPingerStatus() {
  const history = getPingHistory();
  const measured = history.filter((h) => h.ok && typeof h.latencyMs === 'number');
  const avgLatency = measured.length
    ? Math.round(measured.reduce((acc, h) => acc + h.latencyMs, 0) / measured.length)
    : 0;

  return {
    active: Boolean(timer),
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    totalPings,
    successCount,
    lastPingAt,
    nextPingAt,
    averageLatencyMs: avgLatency,
    primaryUrl: activePrimaryUrl,
    targets: getPingTargets(),
    history,
  };
}

module.exports = {
  startPinger,
  reschedulePinger,
  runKeepAliveCycle,
  pingSingleTarget,
  ensurePrimaryTarget,
  getActivePrimaryUrl,
  addPingTarget,
  removePingTarget,
  getPingerStatus,
};
