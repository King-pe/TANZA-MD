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

async function startPinger() {
  const settings = await getSetting('global');
  if (settings.deployedUrl) {
    const check = validateExternalUrl(settings.deployedUrl);
    if (check.valid) {
      addPingTarget({
        id: 'primary-deploy',
        label: 'Primary Deployment URL',
        url: check.url,
        enabled: true,
        lastStatus: null,
        lastLatencyMs: null,
        lastOk: null,
        lastCheckedAt: null,
      });
    }
  }

  const interval = Math.max(60000, Number(settings.pingIntervalMs) || 240000);
  if (timer) clearInterval(timer);

  nextPingAt = new Date(Date.now() + interval).toISOString();
  timer = setInterval(() => {
    runKeepAliveCycle().catch((err) => console.warn('Keep-alive cycle error:', err.message));
  }, interval);

  // Initial heartbeat
  runKeepAliveCycle().catch(() => {});
}

async function reschedulePinger(intervalMs) {
  const safeInterval = Math.max(60000, Math.min(3600000, Number(intervalMs) || 240000));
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
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    totalPings,
    successCount,
    lastPingAt,
    nextPingAt,
    averageLatencyMs: avgLatency,
    targets: getPingTargets(),
    history,
  };
}

module.exports = {
  startPinger,
  reschedulePinger,
  runKeepAliveCycle,
  pingSingleTarget,
  addPingTarget,
  removePingTarget,
  getPingerStatus,
};
