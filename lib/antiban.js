// Per-session Anti-Ban protection & safe human-like pacing guard.
// Note: No automated client can guarantee 100% immunity from platform bans;
// this module lowers risk by avoiding bursts, identical spam, and instant robotic replies.

const MODE_CONFIG = {
  off: { maxPerMinute: Infinity, minGapMs: 0, maxGapMs: 0, repeatWindowMs: 0, maxRepeats: Infinity },
  normal: { maxPerMinute: 18, minGapMs: 450, maxGapMs: 1200, repeatWindowMs: 30000, maxRepeats: 3 },
  strict: { maxPerMinute: 10, minGapMs: 1200, maxGapMs: 2800, repeatWindowMs: 60000, maxRepeats: 2 },
};

const sessionStates = new Map();

function getSessionKey(sock) {
  const id = String(sock?.user?.id || sock?.user?.lid || 'primary')
    .split('@')[0]
    .split(':')[0]
    .replace(/[^a-zA-Z0-9_-]/g, '');
  return id || 'primary';
}

function getState(key) {
  if (!sessionStates.has(key)) {
    sessionStates.set(key, {
      timestamps: [],
      recentTexts: [],
      lastSendAt: 0,
      cooldownUntil: 0,
      throttledCount: 0,
      warningsCount: 0,
      lastWarningReason: '',
      totalSent: 0,
    });
  }
  return sessionStates.get(key);
}

function resolveMode(globalSettings = {}) {
  if (globalSettings.antiBanEnabled === false) return 'off';
  const raw = String(globalSettings.antiBanMode || 'normal').toLowerCase();
  return MODE_CONFIG[raw] ? raw : 'normal';
}

function pruneState(state, now) {
  state.timestamps = state.timestamps.filter((t) => now - t < 60000);
  state.recentTexts = state.recentTexts.filter((item) => now - item.at < 60000);
}

function getRiskLevel(state, mode, now = Date.now()) {
  pruneState(state, now);
  if (mode === 'off') return 'UNKNOWN';
  const cfg = MODE_CONFIG[mode];
  if (state.cooldownUntil > now || state.warningsCount >= 3 || state.timestamps.length >= cfg.maxPerMinute) {
    return 'HIGH';
  }
  if (state.warningsCount > 0 || state.timestamps.length >= Math.floor(cfg.maxPerMinute * 0.7)) {
    return 'MEDIUM';
  }
  return 'LOW';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(min, max) {
  if (max <= min) return min;
  return Math.floor(min + Math.random() * (max - min + 1));
}

function recordConnectionWarning(sock, reason = '') {
  const key = getSessionKey(sock);
  const state = getState(key);
  state.warningsCount += 1;
  state.lastWarningReason = String(reason || '').slice(0, 120);
  // Apply automatic protective cooldown after repeated warnings
  if (state.warningsCount >= 2) {
    state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + 20000);
  }
  return state;
}

async function paceOutgoingMessage(sock, globalSettings = {}, jid = '', previewText = '', options = {}) {
  const mode = resolveMode(globalSettings);
  if (mode === 'off') return { allowed: true, delayedMs: 0, mode };

  const cfg = MODE_CONFIG[mode];
  const key = getSessionKey(sock);
  const state = getState(key);
  const now = Date.now();
  pruneState(state, now);

  // Respect cooldown window (short cap so interactive replies never hang long)
  if (state.cooldownUntil > now && !options.isOwnerSelf) {
    const remaining = state.cooldownUntil - now;
    if (remaining > 15000) {
      state.throttledCount += 1;
      return { allowed: false, reason: 'cooldown', waitMs: remaining, mode };
    }
    await sleep(Math.min(remaining, 3500));
  }

  // Prevent exact duplicate text spam within short window
  const normalizedText = String(previewText || '').trim().slice(0, 140).toLowerCase();
  if (normalizedText && !options.skipRepeatCheck && !options.isOwnerSelf) {
    const sameCount = state.recentTexts.filter(
      (item) => item.jid === jid && item.text === normalizedText && now - item.at < cfg.repeatWindowMs
    ).length;
    if (sameCount >= cfg.maxRepeats) {
      state.throttledCount += 1;
      state.cooldownUntil = Date.now() + 10000;
      return { allowed: false, reason: 'duplicate_spam', waitMs: 10000, mode };
    }
  }

  // Check per-minute cap
  if (state.timestamps.length >= cfg.maxPerMinute && !options.isOwnerSelf) {
    state.throttledCount += 1;
    state.cooldownUntil = Date.now() + 12000;
    return { allowed: false, reason: 'rate_limit', waitMs: 12000, mode };
  }

  // Human-like spacing between messages
  let delayedMs = 0;
  const elapsed = now - state.lastSendAt;
  const targetGap = randomBetween(cfg.minGapMs, cfg.maxGapMs);
  if (state.lastSendAt > 0 && elapsed < targetGap) {
    delayedMs = Math.min(targetGap - elapsed, options.maxDelayMs || 2500);
    if (delayedMs > 0) await sleep(delayedMs);
  }

  // Light composing presence signal (makes bot feel natural, ignores errors)
  if (!options.skipPresence && jid && !jid.includes('status@broadcast') && typeof sock?.sendPresenceUpdate === 'function') {
    sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }

  const sentAt = Date.now();
  state.lastSendAt = sentAt;
  state.timestamps.push(sentAt);
  state.totalSent += 1;
  if (normalizedText) {
    state.recentTexts.push({ jid, text: normalizedText, at: sentAt });
    if (state.recentTexts.length > 60) state.recentTexts.shift();
  }

  return { allowed: true, delayedMs, mode };
}

function getAntiBanStatus(sock, globalSettings = {}) {
  const mode = resolveMode(globalSettings);
  const key = getSessionKey(sock);
  const state = getState(key);
  const now = Date.now();
  pruneState(state, now);
  const cfg = MODE_CONFIG[mode];

  return {
    enabled: mode !== 'off',
    mode,
    maxPerMinute: Number.isFinite(cfg.maxPerMinute) ? cfg.maxPerMinute : null,
    messagesLastMinute: state.timestamps.length,
    totalSent: state.totalSent,
    throttledCount: state.throttledCount,
    warningsCount: state.warningsCount,
    lastWarningReason: state.lastWarningReason,
    cooldownRemainingSec: state.cooldownUntil > now ? Math.ceil((state.cooldownUntil - now) / 1000) : 0,
    riskLevel: getRiskLevel(state, mode, now),
  };
}

function resetAntiBanCounters(sock) {
  const key = getSessionKey(sock);
  sessionStates.delete(key);
}

module.exports = {
  MODE_CONFIG,
  paceOutgoingMessage,
  getAntiBanStatus,
  recordConnectionWarning,
  resetAntiBanCounters,
};
