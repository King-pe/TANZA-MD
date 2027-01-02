const mongoose = require('mongoose');
const config = require('../config');
const fs = require('fs');
const path = require('path');
const { Setting, User, Session, PaymentOrder, UploadedImage, UploadedZip, BotSession } = require('./schema');

mongoose.set('bufferCommands', false);

let mongoConnected = false;

const SESSIONS_INDEX_FILE = path.resolve(process.cwd(), 'auth_sessions_multi', '_sessions_index.json');
const BOT_PREFIXES_FILE = path.resolve(process.cwd(), 'auth_sessions_multi', '_prefixes.json');
const memoryBotPrefixes = new Map();

function loadBotPrefixesFromDisk() {
  try {
    if (!fs.existsSync(BOT_PREFIXES_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(BOT_PREFIXES_FILE, 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const [key, val] of Object.entries(raw)) {
        const cleanKey = String(key || '').replace(/[^a-zA-Z0-9_-]/g, '');
        const cleanPrefix = sanitizeBotPrefix(val);
        if (cleanKey && cleanPrefix) {
          memoryBotPrefixes.set(cleanKey, cleanPrefix);
        }
      }
    }
  } catch {}
}

function saveBotPrefixesToDisk() {
  try {
    fs.mkdirSync(path.dirname(BOT_PREFIXES_FILE), { recursive: true });
    const obj = {};
    for (const [key, val] of memoryBotPrefixes.entries()) {
      obj[key] = val;
    }
    const tmpPath = `${BOT_PREFIXES_FILE}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmpPath, BOT_PREFIXES_FILE);
  } catch {}
}

function sanitizeBotPrefix(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean || /\s/.test(clean)) return '';
  // Allow 1 to 3 non-whitespace characters (supports ., !, #, /, $, *, ?, +, etc.)
  return Array.from(clean).slice(0, 3).join('');
}

loadBotPrefixesFromDisk();

// In-memory store ensures instant boot and full functionality without external MongoDB
const memorySettings = new Map();
const memoryUsers = new Map();
const memoryPaymentOrders = new Map();
const memoryUploadedImages = new Map();
const memoryUploadedZips = new Map();
const memoryBotSessions = new Map();
const memoryGroupGuards = new Map();
const memoryPingTargets = [];
const memoryPingHistory = [];
const memoryAiHistory = [];

function loadBotSessionsIndexFromDisk() {
  try {
    if (!fs.existsSync(SESSIONS_INDEX_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSIONS_INDEX_FILE, 'utf8'));
    if (Array.isArray(raw)) {
      for (const row of raw) {
        if (row && typeof row.sessionId === 'string' && /^[a-zA-Z0-9_-]{8,48}$/.test(row.sessionId)) {
          memoryBotSessions.set(row.sessionId, {
            ...row,
            connected: false,
            status: row.status === 'logged_out' ? 'logged_out' : 'offline',
          });
        }
      }
    }
  } catch {}
}

function saveBotSessionsIndexToDisk() {
  try {
    fs.mkdirSync(path.dirname(SESSIONS_INDEX_FILE), { recursive: true });
    const list = Array.from(memoryBotSessions.values()).map((r) => ({
      sessionId: r.sessionId,
      phone: r.phone || '',
      name: r.name || '',
      method: r.method || 'pair',
      status: r.status || 'offline',
      connected: Boolean(r.connected),
      isRegistered: Boolean(r.isRegistered),
      prefix: sanitizeBotPrefix(r.prefix || ''),
      connectedAt: r.connectedAt || null,
      lastSeenAt: r.lastSeenAt || null,
      createdAt: r.createdAt || null,
    }));
    const tmpPath = `${SESSIONS_INDEX_FILE}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmpPath, SESSIONS_INDEX_FILE);
  } catch {}
}

loadBotSessionsIndexFromDisk();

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
    statusreact: true,
    statusreactemoji: 'auto',
    statuscomment: false,
    statusreply: 'Tanza-MD: Status nzuri sana!',
    antiBanEnabled: true,
    antiBanMode: 'normal',
    autoTyping: true,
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
    officialGroupInvite: config.officialGroupInvite,
    officialGroupJid: (process.env.OFFICIAL_GROUP_JID || '').trim(),
    autoJoinOfficialGroup: true,
    autoReactOfficialGroup: true,
    officialChannelUrl: config.officialChannelUrl,
    officialChannelJid: (process.env.OFFICIAL_CHANNEL_JID || '').trim(),
    autoFollowOfficialChannel: true,
    autoReactOfficialChannel: true,
    autoVoiceReply: false,
    welcomeEnabled: true,
    welcomeText: '',
    bannedGroups: [],
    allowedGroups: [],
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
    coins: 5,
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

async function listBannedGroups() {
  const settings = await getSetting('global');
  return Array.isArray(settings.bannedGroups) ? settings.bannedGroups : [];
}

async function isGroupBanned(groupJid) {
  if (!groupJid) return false;
  const list = await listBannedGroups();
  return list.includes(String(groupJid).trim());
}

async function banGroup(groupJid) {
  const clean = String(groupJid || '').trim();
  if (!clean.endsWith('@g.us')) return { ok: false, error: 'JID ya group si sahihi (lazima iishie na @g.us).' };
  const list = await listBannedGroups();
  if (!list.includes(clean)) {
    list.push(clean);
    await updateSetting('global', { bannedGroups: list });
  }
  return { ok: true, groupJid: clean, total: list.length };
}

async function unbanGroup(groupJid) {
  const clean = String(groupJid || '').trim();
  const list = await listBannedGroups();
  const next = list.filter((g) => g !== clean);
  if (next.length !== list.length) {
    await updateSetting('global', { bannedGroups: next });
  }
  return { ok: true, groupJid: clean, removed: next.length !== list.length, total: next.length };
}

async function listAllowedGroups() {
  const settings = await getSetting('global');
  return Array.isArray(settings.allowedGroups) ? settings.allowedGroups : [];
}

async function isGroupAllowed(groupJid) {
  if (!groupJid) return false;
  const list = await listAllowedGroups();
  return list.includes(String(groupJid).trim());
}

async function addAllowedGroup(groupJid) {
  const clean = String(groupJid || '').trim();
  if (!clean.endsWith('@g.us')) {
    return { ok: false, error: 'JID ya group si sahihi (lazima iishie na @g.us).' };
  }
  const list = await listAllowedGroups();
  if (!list.includes(clean)) {
    list.push(clean);
    await updateSetting('global', { allowedGroups: list });
  }
  return { ok: true, groupJid: clean, total: list.length };
}

async function removeAllowedGroup(groupJid) {
  const clean = String(groupJid || '').trim();
  const list = await listAllowedGroups();
  const next = list.filter((g) => g !== clean);
  if (next.length !== list.length) {
    await updateSetting('global', { allowedGroups: next });
  }
  return { ok: true, groupJid: clean, removed: next.length !== list.length, total: next.length };
}

function maskApiKey(rawKey) {
  const clean = String(rawKey || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}***`;
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

async function setUserTanzaApiKey(jid, rawKey) {
  const cleanKey = String(rawKey || '').trim();
  if (!cleanKey || cleanKey.length < 12 || cleanKey.length > 256 || /\s/.test(cleanKey)) {
    return { ok: false, error: 'API key si sahihi (angalau herufi 12 bila nafasi).' };
  }
  await updateUser(jid, { tanzaApiKey: cleanKey });
  return { ok: true, masked: maskApiKey(cleanKey) };
}

async function getUserTanzaApiKey(jid) {
  if (!jid) return '';
  const user = await getUser(jid);
  return String(user?.tanzaApiKey || '').trim();
}

async function clearUserTanzaApiKey(jid) {
  if (!jid) return { ok: false };
  await updateUser(jid, { tanzaApiKey: '' });
  return { ok: true };
}

async function getEffectiveTanzaApiKey(senderJid, botUserJid = '') {
  if (senderJid) {
    const senderKey = await getUserTanzaApiKey(senderJid);
    if (senderKey) return senderKey;
  }
  if (botUserJid) {
    const cleanBotJid = `${String(botUserJid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '')}@s.whatsapp.net`;
    if (cleanBotJid !== '@s.whatsapp.net') {
      const botKey = await getUserTanzaApiKey(cleanBotJid);
      if (botKey) return botKey;
    }
  }
  return '';
}

async function getUserCoins(jid) {
  const user = await getUser(jid);
  const val = Number(user.coins);
  return Number.isFinite(val) ? Math.max(0, Math.floor(val)) : 0;
}

async function addUserCoins(jid, amount) {
  const delta = Math.max(0, Math.floor(Number(amount) || 0));
  const current = await getUserCoins(jid);
  const next = current + delta;
  await updateUser(jid, { coins: next });
  return next;
}

async function deductUserCoin(jid, cost = 1) {
  const take = Math.max(1, Math.floor(Number(cost) || 1));
  const current = await getUserCoins(jid);
  if (current < take) {
    return { ok: false, remaining: current };
  }
  const next = current - take;
  await updateUser(jid, { coins: next });
  return { ok: true, remaining: next };
}

async function createPaymentOrder(order) {
  const doc = {
    id: String(order.id),
    ablinerId: String(order.ablinerId || ''),
    userJid: String(order.userJid),
    replyJid: String(order.replyJid || order.userJid),
    phone: String(order.phone),
    currency: String(order.currency || 'TZS'),
    amount: Math.floor(Number(order.amount) || 0),
    coins: Math.floor(Number(order.coins) || 0),
    status: 'pending',
    credited: false,
    error: '',
    createdAt: new Date(),
    completedAt: null,
  };
  memoryPaymentOrders.set(doc.id, doc);
  if (isMongoReady()) {
    try {
      await PaymentOrder.create(doc);
    } catch (err) {
      console.warn('PaymentOrder create fallback to memory:', err.message);
    }
  }
  return doc;
}

async function getPaymentOrder(idOrRef) {
  const key = String(idOrRef || '').trim();
  if (!key) return null;
  if (memoryPaymentOrders.has(key)) return memoryPaymentOrders.get(key);
  for (const order of memoryPaymentOrders.values()) {
    if (order.ablinerId && order.ablinerId === key) return order;
  }
  if (isMongoReady()) {
    try {
      const found = await PaymentOrder.findOne({
        $or: [{ id: key }, { ablinerId: key }],
      }).lean();
      if (found) {
        memoryPaymentOrders.set(found.id, found);
        return found;
      }
    } catch {}
  }
  return null;
}

async function markOrderCompletedAndCredit(idOrRef) {
  const order = await getPaymentOrder(idOrRef);
  if (!order) return { ok: false, notFound: true };
  if (order.credited) {
    return { ok: true, alreadyCredited: true, order };
  }

  // Lock credited flag first (atomic in MongoDB when available)
  if (isMongoReady()) {
    try {
      const updated = await PaymentOrder.findOneAndUpdate(
        { id: order.id, credited: false },
        { status: 'completed', credited: true, completedAt: new Date() },
        { new: true }
      ).lean();
      if (!updated) {
        const existing = await PaymentOrder.findOne({ id: order.id }).lean();
        return { ok: true, alreadyCredited: true, order: existing || order };
      }
      memoryPaymentOrders.set(order.id, updated);
      const newBalance = await addUserCoins(updated.userJid, updated.coins);
      return { ok: true, alreadyCredited: false, order: updated, newBalance };
    } catch (err) {
      console.warn('PaymentOrder complete fallback to memory:', err.message);
    }
  }

  const memOrder = memoryPaymentOrders.get(order.id) || order;
  if (memOrder.credited) {
    return { ok: true, alreadyCredited: true, order: memOrder };
  }
  memOrder.status = 'completed';
  memOrder.credited = true;
  memOrder.completedAt = new Date();
  memoryPaymentOrders.set(order.id, memOrder);
  const newBalance = await addUserCoins(memOrder.userJid, memOrder.coins);
  return { ok: true, alreadyCredited: false, order: memOrder, newBalance };
}

async function markOrderFailed(idOrRef, reason = '') {
  const order = await getPaymentOrder(idOrRef);
  if (!order || order.credited) return order;
  order.status = 'failed';
  order.error = String(reason || '').slice(0, 200);
  order.completedAt = new Date();
  memoryPaymentOrders.set(order.id, order);
  if (isMongoReady()) {
    try {
      await PaymentOrder.findOneAndUpdate(
        { id: order.id, credited: false },
        { status: 'failed', error: order.error, completedAt: order.completedAt }
      );
    } catch {}
  }
  return order;
}

async function listPaymentOrders(limit = 50) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  if (isMongoReady()) {
    try {
      const rows = await PaymentOrder.find({})
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .lean();
      return rows;
    } catch {}
  }
  return Array.from(memoryPaymentOrders.values())
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .slice(0, safeLimit);
}

async function getPaymentStats() {
  let orders = [];
  if (isMongoReady()) {
    try {
      orders = await PaymentOrder.find({}).sort({ createdAt: -1 }).limit(500).lean();
    } catch {
      orders = Array.from(memoryPaymentOrders.values());
    }
  } else {
    orders = Array.from(memoryPaymentOrders.values());
  }

  let completedOrders = 0;
  let pendingOrders = 0;
  let failedOrders = 0;
  let totalCoinsSold = 0;
  const uniquePaidPhones = new Set();
  const revenueByCurrency = { TZS: 0, UGX: 0 };

  for (const order of orders) {
    const status = String(order.status || 'pending').toLowerCase();
    if (status === 'completed' || order.credited) {
      completedOrders += 1;
      totalCoinsSold += Number(order.coins) || 0;
      const cur = String(order.currency || 'TZS').toUpperCase();
      revenueByCurrency[cur] = (revenueByCurrency[cur] || 0) + (Number(order.amount) || 0);
      const payerKey = String(order.phone || order.userJid || '').trim();
      if (payerKey) uniquePaidPhones.add(payerKey);
    } else if (status === 'failed') {
      failedOrders += 1;
    } else {
      pendingOrders += 1;
    }
  }

  return {
    totalOrders: orders.length,
    completedOrders,
    pendingOrders,
    failedOrders,
    uniquePaidUsers: uniquePaidPhones.size,
    totalCoinsSold,
    revenueByCurrency,
    recentOrders: orders.slice(0, 50).map((o) => ({
      id: o.id,
      phone: o.phone || '',
      currency: o.currency || 'TZS',
      amount: Number(o.amount) || 0,
      coins: Number(o.coins) || 0,
      status: o.status || 'pending',
      createdAt: o.createdAt || null,
      completedAt: o.completedAt || null,
    })),
  };
}

async function upsertBotSession(sessionId, patch = {}) {
  const safeId = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const existing = memoryBotSessions.get(safeId) || {
    sessionId: safeId,
    phone: '',
    name: '',
    method: 'pair',
    status: 'starting',
    connected: false,
    isRegistered: false,
    connectedAt: null,
    lastSeenAt: new Date(),
    createdAt: new Date(),
  };
  const updated = Object.assign({}, existing, patch, {
    sessionId: safeId,
    lastSeenAt: patch.lastSeenAt || new Date(),
  });
  memoryBotSessions.set(safeId, updated);
  saveBotSessionsIndexToDisk();
  if (isMongoReady()) {
    try {
      await BotSession.findOneAndUpdate(
        { sessionId: safeId },
        { $set: updated },
        { upsert: true, new: true }
      );
    } catch {}
  }
  return updated;
}

async function getBotSession(sessionId) {
  const safeId = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  if (memoryBotSessions.has(safeId)) return memoryBotSessions.get(safeId);
  if (isMongoReady()) {
    try {
      const found = await BotSession.findOne({ sessionId: safeId }).lean();
      if (found) {
        memoryBotSessions.set(safeId, found);
        return found;
      }
    } catch {}
  }
  return null;
}

async function listBotSessions(options = {}) {
  const onlyRegistered = Boolean(options.onlyRegistered);
  let rows = [];
  if (isMongoReady()) {
    try {
      const filter = onlyRegistered ? { isRegistered: true } : {};
      rows = await BotSession.find(filter).sort({ lastSeenAt: -1 }).limit(500).lean();
      for (const r of rows) {
        memoryBotSessions.set(r.sessionId, r);
      }
      return rows;
    } catch {}
  }
  rows = Array.from(memoryBotSessions.values());
  if (onlyRegistered) rows = rows.filter((r) => r.isRegistered);
  return rows.sort((a, b) => new Date(b.lastSeenAt || 0) - new Date(a.lastSeenAt || 0));
}

async function deleteBotSession(sessionId) {
  const safeId = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return false;
  memoryBotSessions.delete(safeId);
  saveBotSessionsIndexToDisk();
  if (isMongoReady()) {
    try {
      await BotSession.deleteOne({ sessionId: safeId });
    } catch {}
  }
  return true;
}

async function saveUploadedImage({ filename, mimeType = 'image/png', dataBase64, sizeBytes = 0, uploadedBy = '' }) {
  const safeName = String(filename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeName || !dataBase64) return null;
  const doc = {
    filename: safeName,
    mimeType,
    dataBase64,
    sizeBytes,
    uploadedBy,
    createdAt: new Date(),
  };
  memoryUploadedImages.set(safeName, doc);
  if (memoryUploadedImages.size > 100) {
    const oldest = memoryUploadedImages.keys().next().value;
    memoryUploadedImages.delete(oldest);
  }
  if (isMongoReady()) {
    try {
      await UploadedImage.findOneAndUpdate({ filename: safeName }, doc, { upsert: true, new: true });
    } catch (err) {
      console.warn('UploadedImage save fallback to memory:', err.message);
    }
  }
  return doc;
}

async function getUploadedImage(filename) {
  const safeName = String(filename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeName) return null;
  if (memoryUploadedImages.has(safeName)) return memoryUploadedImages.get(safeName);
  if (isMongoReady()) {
    try {
      const found = await UploadedImage.findOne({ filename: safeName }).lean();
      if (found) {
        memoryUploadedImages.set(safeName, found);
        return found;
      }
    } catch {}
  }
  return null;
}

async function listUploadedImages(limit = 30) {
  const out = [];
  if (isMongoReady()) {
    try {
      const rows = await UploadedImage.find({}, { dataBase64: 0 })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean();
      return rows;
    } catch {}
  }
  for (const item of memoryUploadedImages.values()) {
    out.push({
      filename: item.filename,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      uploadedBy: item.uploadedBy,
      createdAt: item.createdAt,
    });
  }
  return out.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit);
}

async function saveUploadedZip({ filename, originalName = '', mimeType = 'application/zip', dataBase64, sizeBytes = 0, uploadedBy = '' }) {
  const safeName = String(filename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeName || !safeName.toLowerCase().endsWith('.zip') || !dataBase64) return null;
  const doc = {
    filename: safeName,
    originalName: String(originalName || safeName).slice(0, 120),
    mimeType,
    dataBase64,
    sizeBytes,
    uploadedBy,
    createdAt: new Date(),
  };
  memoryUploadedZips.set(safeName, doc);
  if (memoryUploadedZips.size > 40) {
    const oldest = memoryUploadedZips.keys().next().value;
    memoryUploadedZips.delete(oldest);
  }
  if (isMongoReady()) {
    try {
      await UploadedZip.findOneAndUpdate({ filename: safeName }, doc, { upsert: true, new: true });
    } catch (err) {
      console.warn('UploadedZip save fallback to memory:', err.message);
    }
  }
  return doc;
}

async function getUploadedZip(filename) {
  const safeName = String(filename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeName) return null;
  if (memoryUploadedZips.has(safeName)) return memoryUploadedZips.get(safeName);
  if (isMongoReady()) {
    try {
      const found = await UploadedZip.findOne({ filename: safeName }).lean();
      if (found) {
        memoryUploadedZips.set(safeName, found);
        return found;
      }
    } catch {}
  }
  return null;
}

async function listUploadedZips(limit = 30) {
  if (isMongoReady()) {
    try {
      return await UploadedZip.find({}, { dataBase64: 0 })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean();
    } catch {}
  }
  const out = [];
  for (const item of memoryUploadedZips.values()) {
    out.push({
      filename: item.filename,
      originalName: item.originalName,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      uploadedBy: item.uploadedBy,
      createdAt: item.createdAt,
    });
  }
  return out.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit);
}

function resolvePrefixStoreKey(sessionIdOrPhone) {
  const clean = String(sessionIdOrPhone || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/[^a-zA-Z0-9_-]/g, '');
  return clean || 'primary';
}

async function getBotPrefix(sessionIdOrPhone, fallbackPrefix = '.') {
  const key = resolvePrefixStoreKey(sessionIdOrPhone);
  const fallback = sanitizeBotPrefix(fallbackPrefix) || '.';
  if (memoryBotPrefixes.has(key)) {
    return memoryBotPrefixes.get(key) || fallback;
  }
  const session = await getBotSession(key);
  if (session?.prefix) {
    const clean = sanitizeBotPrefix(session.prefix);
    if (clean) {
      memoryBotPrefixes.set(key, clean);
      return clean;
    }
  }
  if (isMongoReady()) {
    try {
      const setting = await Setting.findOne({ id: `prefix:${key}` }).lean();
      if (setting?.prefix) {
        const clean = sanitizeBotPrefix(setting.prefix);
        if (clean) {
          memoryBotPrefixes.set(key, clean);
          return clean;
        }
      }
    } catch {}
  }
  return fallback;
}

async function setBotPrefix(sessionIdOrPhone, rawPrefix) {
  const key = resolvePrefixStoreKey(sessionIdOrPhone);
  const clean = sanitizeBotPrefix(rawPrefix);
  if (!clean) {
    return { ok: false, error: 'Prefix si sahihi. Tumia alama 1 hadi 3 bila nafasi (mfano: `.` au `!` au `#` au `/`).' };
  }
  memoryBotPrefixes.set(key, clean);
  saveBotPrefixesToDisk();

  if (memoryBotSessions.has(key)) {
    await upsertBotSession(key, { prefix: clean });
  }
  if (isMongoReady()) {
    try {
      await Setting.findOneAndUpdate(
        { id: `prefix:${key}` },
        { $set: { id: `prefix:${key}`, prefix: clean } },
        { upsert: true, new: true }
      );
    } catch {}
  }
  return { ok: true, key, prefix: clean };
}

async function clearBotPrefix(sessionIdOrPhone, fallbackPrefix = '.') {
  const key = resolvePrefixStoreKey(sessionIdOrPhone);
  memoryBotPrefixes.delete(key);
  saveBotPrefixesToDisk();
  if (memoryBotSessions.has(key)) {
    await upsertBotSession(key, { prefix: '' });
  }
  if (isMongoReady()) {
    try {
      await Setting.deleteOne({ id: `prefix:${key}` });
    } catch {}
  }
  return { ok: true, key, prefix: sanitizeBotPrefix(fallbackPrefix) || '.' };
}

module.exports = {
  connectDB,
  isMongoReady,
  getSetting,
  updateSetting,
  getUser,
  updateUser,
  getUserCoins,
  addUserCoins,
  deductUserCoin,
  createPaymentOrder,
  getPaymentOrder,
  markOrderCompletedAndCredit,
  markOrderFailed,
  listPaymentOrders,
  getPaymentStats,
  upsertBotSession,
  getBotSession,
  listBotSessions,
  deleteBotSession,
  saveUploadedImage,
  getUploadedImage,
  listUploadedImages,
  saveUploadedZip,
  getUploadedZip,
  listUploadedZips,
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
  listBannedGroups,
  isGroupBanned,
  banGroup,
  unbanGroup,
  listAllowedGroups,
  isGroupAllowed,
  addAllowedGroup,
  removeAllowedGroup,
  maskApiKey,
  setUserTanzaApiKey,
  getUserTanzaApiKey,
  clearUserTanzaApiKey,
  getEffectiveTanzaApiKey,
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
  sanitizeBotPrefix,
  getBotPrefix,
  setBotPrefix,
  clearBotPrefix,
};
