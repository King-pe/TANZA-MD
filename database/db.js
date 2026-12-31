const mongoose = require('mongoose');
const config = require('../config');
const { Setting, User, Session } = require('./schema');

mongoose.set('bufferCommands', false);

let mongoConnected = false;

// In-memory store ensures instant boot and full functionality without external MongoDB
const memorySettings = new Map();
const memoryUsers = new Map();
const memoryGroupGuards = new Map();
const memoryPingTargets = [];
const memoryPingHistory = [];
const memoryAiHistory = [];

const DEFAULT_BANNED_WORDS = [
  'porn',
  'xxx',
  'nude',
  'casino scam',
  'malaya',
  'msenge',
  'kuma',
  'mboo',
  'matako',
  'tombwa',
  'tuma hela',
];

function createDefaultGlobalSetting() {
  return {
    id: 'global',
    react: false,
    statusview: true,
    statuscomment: false,
    statusreply: 'Tanza-MD: Status nzuri sana!',
    prefix: config.prefix || '.',
    mode: config.defaultMode || 'private',
    ownerNumber: config.ownerNumber || '',
    deployedUrl: config.deployedUrl || '',
    pingIntervalMs: config.pingIntervalMs || 180000,
    publicPairingEnabled: true,
    autoAiPrivate: true,
    autoAiGroup: false,
    antiKickEnabled: true,
    autoRejoinEnabled: true,
    antiRogueAdminEnabled: true,
    ruleModerationEnabled: true,
    blockLinks: true,
    warningLimit: 2,
    bannedWords: [...DEFAULT_BANNED_WORDS],
    pairedAiUsers: [],
    allowOwnerBypassProtection: false,
  };
}

function createDefaultGroupSetting(jid) {
  return {
    id: jid,
    react: false,
    antilink: true,
    antitoxic: true,
    antikick: true,
  };
}

function createDefaultUser(jid) {
  const trialExpiry = new Date();
  trialExpiry.setDate(trialExpiry.getDate() + 30);
  return {
    id: jid,
    joinedAt: new Date(),
    premiumUntil: trialExpiry,
    isTrialUsed: true,
    warnings: 0,
    banned: false,
    banReason: '',
    bannedAt: null,
    lastOrder: null,
  };
}

function createDefaultGroupGuard(jid) {
  return {
    id: jid,
    subject: 'Unknown Group',
    inviteCode: '',
    lockdownActive: false,
    lockdownReason: '',
    lockdownAt: null,
    suspendedAdmins: [],
    violationLogs: [],
    updatedAt: new Date().toISOString(),
  };
}

async function connectDB(uri) {
  const targetUri = uri || process.env.MONGODB_URI;
  if (!targetUri) {
    console.log('ℹ️ MongoDB URI not configured — using fast in-memory store');
    return false;
  }
  try {
    await mongoose.connect(targetUri, { serverSelectionTimeoutMS: 5000 });
    mongoConnected = true;
    console.log('🌍 Connected to MongoDB');
    return true;
  } catch (err) {
    mongoConnected = false;
    console.warn('⚠️ MongoDB not connected — using in-memory store:', err.message);
    return false;
  }
}

function isMongoReady() {
  return mongoConnected && mongoose.connection.readyState === 1;
}

async function getSetting(jid = 'global') {
  if (isMongoReady()) {
    try {
      let setting = await Setting.findOne({ id: jid }).lean();
      if (!setting) {
        const base = jid === 'global' ? createDefaultGlobalSetting() : createDefaultGroupSetting(jid);
        const created = await Setting.create(base);
        return created.toObject();
      }
      return setting;
    } catch (err) {
      console.warn('DB getSetting fallback to memory:', err.message);
    }
  }
  if (!memorySettings.has(jid)) {
    memorySettings.set(jid, jid === 'global' ? createDefaultGlobalSetting() : createDefaultGroupSetting(jid));
  }
  return memorySettings.get(jid);
}

async function updateSetting(jid, update) {
  const current = await getSetting(jid);
  const merged = { ...current, ...update, id: jid };
  memorySettings.set(jid, merged);

  if (isMongoReady()) {
    try {
      const updated = await Setting.findOneAndUpdate({ id: jid }, update, {
        new: true,
        upsert: true,
      }).lean();
      if (updated) {
        memorySettings.set(jid, updated);
        return updated;
      }
    } catch (err) {
      console.warn('DB updateSetting fallback to memory:', err.message);
    }
  }
  return merged;
}

async function getUser(jid) {
  if (isMongoReady()) {
    try {
      let user = await User.findOne({ id: jid }).lean();
      if (!user) {
        const created = await User.create(createDefaultUser(jid));
        return created.toObject();
      }
      return user;
    } catch (err) {
      console.warn('DB getUser fallback to memory:', err.message);
    }
  }
  if (!memoryUsers.has(jid)) {
    memoryUsers.set(jid, createDefaultUser(jid));
  }
  return memoryUsers.get(jid);
}

async function updateUser(jid, update) {
  const current = await getUser(jid);
  const merged = { ...current, ...update, id: jid };
  memoryUsers.set(jid, merged);

  if (isMongoReady()) {
    try {
      const updated = await User.findOneAndUpdate({ id: jid }, update, {
        new: true,
        upsert: true,
      }).lean();
      if (updated) {
        memoryUsers.set(jid, updated);
        return updated;
      }
    } catch (err) {
      console.warn('DB updateUser fallback to memory:', err.message);
    }
  }
  return merged;
}

function listBannedUsers() {
  const results = [];
  for (const user of memoryUsers.values()) {
    if (user.banned) {
      results.push({
        id: user.id,
        phone: user.id.split('@')[0],
        warnings: user.warnings || 0,
        banReason: user.banReason || 'Rule violation',
        bannedAt: user.bannedAt || null,
      });
    }
  }
  return results.sort((a, b) => new Date(b.bannedAt || 0) - new Date(a.bannedAt || 0));
}

function getGroupGuard(jid) {
  if (!memoryGroupGuards.has(jid)) {
    memoryGroupGuards.set(jid, createDefaultGroupGuard(jid));
  }
  return memoryGroupGuards.get(jid);
}

function updateGroupGuard(jid, updater) {
  const guard = getGroupGuard(jid);
  const updated = typeof updater === 'function' ? updater(guard) : { ...guard, ...updater };
  updated.updatedAt = new Date().toISOString();
  memoryGroupGuards.set(jid, updated);
  return updated;
}

function listGroupGuards() {
  return Array.from(memoryGroupGuards.values());
}

function getTanzaApiKey() {
  const raw = String(process.env.TANZA_AI_API_KEY || '').trim();
  return raw.replace(/^['"]|['"]$/g, '').trim();
}

function getTanzaApiKeyStatus() {
  const key = getTanzaApiKey();
  if (key) {
    return { configured: true, source: 'env' };
  }
  return { configured: false, source: 'none' };
}

function normalizePairedPhone(phoneOrJid) {
  const raw = String(phoneOrJid || '').split('@')[0].split(':')[0];
  return config.normalizePhone(raw);
}

async function listPairedAiUsers() {
  const settings = await getSetting('global');
  return Array.isArray(settings.pairedAiUsers) ? settings.pairedAiUsers : [];
}

async function isPairedAiUser(phoneOrJid) {
  const phone = normalizePairedPhone(phoneOrJid);
  if (!phone) return false;
  const list = await listPairedAiUsers();
  return list.includes(phone);
}

async function addPairedAiUser(phoneOrJid) {
  const phone = normalizePairedPhone(phoneOrJid);
  if (!phone || phone.length < 9) {
    return { ok: false, error: 'Namba sio sahihi. Tumia format: 255712345678' };
  }
  const list = await listPairedAiUsers();
  if (list.includes(phone)) {
    return { ok: true, phone, alreadyPaired: true, list };
  }
  const next = [...list, phone];
  await updateSetting('global', { pairedAiUsers: next });
  return { ok: true, phone, alreadyPaired: false, list: next };
}

async function removePairedAiUser(phoneOrJid) {
  const phone = normalizePairedPhone(phoneOrJid);
  if (!phone) {
    return { ok: false, error: 'Namba sio sahihi.' };
  }
  const list = await listPairedAiUsers();
  if (!list.includes(phone)) {
    return { ok: false, error: `Namba ${phone} haipo kwenye orodha ya walioshirikishwa AI.` };
  }
  const next = list.filter((p) => p !== phone);
  await updateSetting('global', { pairedAiUsers: next });
  return { ok: true, phone, list: next };
}

function getPingTargets() {
  return memoryPingTargets;
}

function addPingTarget(target) {
  const exists = memoryPingTargets.find((t) => t.url === target.url);
  if (exists) return exists;
  memoryPingTargets.push(target);
  return target;
}

function removePingTarget(id) {
  const idx = memoryPingTargets.findIndex((t) => t.id === id);
  if (idx === -1) return false;
  memoryPingTargets.splice(idx, 1);
  return true;
}

function recordPingHistory(entry) {
  memoryPingHistory.unshift(entry);
  if (memoryPingHistory.length > 60) {
    memoryPingHistory.length = 60;
  }
}

function getPingHistory() {
  return memoryPingHistory;
}

function recordAiHistory(entry) {
  memoryAiHistory.unshift(entry);
  if (memoryAiHistory.length > 30) {
    memoryAiHistory.length = 30;
  }
}

function getAiHistory() {
  return memoryAiHistory;
}

async function saveSessionBackup(sessionId, jsonString) {
  if (!isMongoReady() || !jsonString) return false;
  try {
    await Session.findOneAndUpdate(
      { id: sessionId },
      { session: jsonString },
      { new: true, upsert: true }
    );
    return true;
  } catch (err) {
    console.warn('Session backup save failed:', err.message);
    return false;
  }
}

async function loadSessionBackup(sessionId) {
  if (!isMongoReady()) return null;
  try {
    const doc = await Session.findOne({ id: sessionId }).lean();
    return doc?.session || null;
  } catch (err) {
    console.warn('Session backup load failed:', err.message);
    return null;
  }
}

async function clearSessionBackup(sessionId) {
  if (!isMongoReady()) return false;
  try {
    await Session.deleteOne({ id: sessionId });
    return true;
  } catch (err) {
    console.warn('Session backup clear failed:', err.message);
    return false;
  }
}

module.exports = {
  connectDB,
  isMongoReady,
  getSetting,
  updateSetting,
  getUser,
  updateUser,
  listBannedUsers,
  getGroupGuard,
  updateGroupGuard,
  listGroupGuards,
  getTanzaApiKey,
  getTanzaApiKeyStatus,
  listPairedAiUsers,
  isPairedAiUser,
  addPairedAiUser,
  removePairedAiUser,
  getPingTargets,
  addPingTarget,
  removePingTarget,
  recordPingHistory,
  getPingHistory,
  recordAiHistory,
  getAiHistory,
  saveSessionBackup,
  loadSessionBackup,
  clearSessionBackup,
};
