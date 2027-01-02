const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const qrcode = require('qrcode');
const pino = require('pino');

const config = require('../config');
const {
  getSetting,
  updateSetting,
  upsertBotSession,
  getBotSession,
  listBotSessions,
  deleteBotSession,
  saveSessionBackup,
  loadSessionBackup,
  clearSessionBackup,
} = require('../database/db');
const { getBareNumber, cacheGroupInvite } = require('./protection');
const {
  ensureAutoJoinOfficialGroup,
  ensureAutoFollowOfficialChannel,
} = require('./official-group');

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,48}$/;
const BROWSER_PROFILE = ['Ubuntu', 'Chrome', '20.0.04'];
const BROWSER_LABEL = 'Google Chrome (Ubuntu)';
const waLogger = pino({ level: 'silent' });

function isDirWritable(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probe = path.join(dirPath, `.write-test-${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveMultiSessionsDir() {
  const isServerless = Boolean(
    process.env.VERCEL ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.LAMBDA_TASK_ROOT ||
      process.cwd().startsWith('/var/task')
  );
  const tmpDir = path.join(os.tmpdir(), 'tanza_md_multi_sessions');
  if (isServerless) {
    fs.mkdirSync(tmpDir, { recursive: true });
    return tmpDir;
  }
  const localDir = path.resolve(process.cwd(), 'auth_sessions_multi');
  if (isDirWritable(localDir)) {
    return localDir;
  }
  fs.mkdirSync(tmpDir, { recursive: true });
  return tmpDir;
}

const MULTI_SESSIONS_DIR = resolveMultiSessionsDir();
const activeSessions = new Map();

function sanitizeSessionId(raw) {
  const clean = String(raw || '').trim();
  return SESSION_ID_RE.test(clean) ? clean : '';
}

function generateSessionId() {
  return `tz-${crypto.randomBytes(6).toString('hex')}`;
}

function getSessionDir(sessionId) {
  const safeId = sanitizeSessionId(sessionId);
  if (!safeId) throw new Error('Invalid sessionId');
  const resolved = path.resolve(MULTI_SESSIONS_DIR, safeId);
  if (!resolved.startsWith(MULTI_SESSIONS_DIR + path.sep)) {
    throw new Error('Unsafe session directory path');
  }
  return resolved;
}

function backupKey(sessionId) {
  return `tanza-user-session:${sessionId}`;
}

function createMultiSessionManager({
  loadBaileys,
  isServerless,
  attachEvents,
}) {
  async function restoreCredsFromBackup(sessionId, dirPath) {
    const credsPath = path.join(dirPath, 'creds.json');
    if (fs.existsSync(credsPath)) return;
    const backup = await loadSessionBackup(backupKey(sessionId));
    if (!backup) return;
    try {
      const parsed = JSON.parse(backup);
      if (!parsed || !parsed.registered) return;
      fs.mkdirSync(dirPath, { recursive: true });
      fs.writeFileSync(credsPath, backup, 'utf8');
    } catch {}
  }

  async function waitForReady(entry, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (entry.sock && typeof entry.sock.requestPairingCode === 'function') {
        if (entry.qrRaw || entry.wsReady) {
          await new Promise((r) => setTimeout(r, 900));
          return true;
        }
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return Boolean(
      entry.sock &&
        typeof entry.sock.requestPairingCode === 'function' &&
        (entry.qrRaw || entry.wsReady)
    );
  }

  async function waitForQr(entry, timeoutMs = 7000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (entry.connected || entry.qrDataUrl) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return Boolean(entry.qrDataUrl || entry.connected);
  }

  async function startSession(sessionId, options = {}) {
    const safeId = sanitizeSessionId(sessionId) || generateSessionId();
    const method = options.method === 'qr' ? 'qr' : 'pair';
    const initialPhone = config.normalizePhone(options.phone || '');

    let entry = activeSessions.get(safeId);
    if (!entry) {
      entry = {
        sessionId: safeId,
        sock: null,
        qrRaw: null,
        qrDataUrl: null,
        pairingCode: '',
        phone: initialPhone,
        name: '',
        method,
        status: 'starting',
        connected: false,
        isRegistered: false,
        wsReady: false,
        lastError: '',
        connectedAt: null,
        lastSeenAt: new Date(),
        reconnectTimer: null,
        starting: null,
        disposed: false,
      };
      activeSessions.set(safeId, entry);
    } else if (options.method) {
      entry.method = method;
    }

    if (entry.starting) return entry.starting;

    entry.disposed = false;
    entry.starting = (async () => {
      if (entry.reconnectTimer) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = null;
      }
      entry.status = 'starting';
      entry.lastError = '';
      entry.wsReady = false;

      const sessionDir = getSessionDir(safeId);
      fs.mkdirSync(sessionDir, { recursive: true });
      await restoreCredsFromBackup(safeId, sessionDir);

      const baileys = loadBaileys();
      const makeWASocket = baileys.default || baileys.makeWASocket || baileys;
      const {
        Browsers,
        DisconnectReason,
        makeCacheableSignalKeyStore,
        useMultiFileAuthState,
        fetchLatestBaileysVersion,
      } = baileys;
      const browserProfile = Browsers?.ubuntu ? Browsers.ubuntu('Chrome') : BROWSER_PROFILE;

      const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
      let version = undefined;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {}

      let credWriteChain = Promise.resolve();
      const persistCreds = async () => {
        credWriteChain = credWriteChain
          .then(async () => {
            await saveCreds();
            try {
              if (!state.creds?.registered) return;
              const credsPath = path.join(sessionDir, 'creds.json');
              if (fs.existsSync(credsPath)) {
                await saveSessionBackup(backupKey(safeId), fs.readFileSync(credsPath, 'utf8'));
              }
            } catch {}
          })
          .catch(() => {});
        return credWriteChain;
      };

      const sock = makeWASocket({
        version,
        logger: waLogger,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, waLogger),
        },
        printQRInTerminal: false,
        browser: browserProfile,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        keepAliveIntervalMs: 30000,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        retryRequestDelayMs: 500,
        getMessage: async () => undefined,
      });

      entry.sock = sock;
      if (state.creds?.registered) {
        entry.isRegistered = true;
      }

      sock.ev.on('creds.update', persistCreds);

      sock.ev.on('connection.update', async (update) => {
        if (entry.disposed) return;
        const { connection, lastDisconnect, qr } = update;

        if (connection) {
          entry.status = connection;
          entry.lastSeenAt = new Date();
          if (connection === 'open') {
            entry.wsReady = true;
          }
        }

        if (qr) {
          entry.qrRaw = qr;
          entry.wsReady = true;
          entry.status = 'qr';
          try {
            entry.qrDataUrl = await qrcode.toDataURL(qr, { width: 320, margin: 2 });
          } catch {
            entry.qrDataUrl = null;
          }
        }

        if (connection === 'open') {
          entry.qrRaw = null;
          entry.qrDataUrl = null;
          entry.pairingCode = '';
          entry.connected = true;
          entry.isRegistered = true;
          entry.status = 'open';
          entry.lastError = '';
          entry.connectedAt = entry.connectedAt || new Date();
          entry.lastSeenAt = new Date();
          entry.reconnectAttempts = 0;
          entry.phone = getBareNumber(sock?.user?.id || '') || entry.phone;
          entry.name = sock?.user?.name || config.botName;

          await upsertBotSession(safeId, {
            phone: entry.phone,
            name: entry.name,
            method: entry.method,
            status: 'open',
            connected: true,
            isRegistered: true,
            connectedAt: entry.connectedAt,
            lastSeenAt: entry.lastSeenAt,
          });

          // Always attempt auto-join into official group & auto-follow official channel
          ensureAutoJoinOfficialGroup(sock, safeId).catch(() => {});
          ensureAutoFollowOfficialChannel(sock, safeId).catch(() => {});

          try {
            const groups = await sock.groupFetchAllParticipating();
            for (const gJid of Object.keys(groups || {})) {
              await cacheGroupInvite(sock, gJid);
            }
          } catch {}
        }

        if (connection === 'close') {
          entry.connected = false;
          entry.wsReady = false;
          entry.lastSeenAt = new Date();
          const statusCode = lastDisconnect?.error?.output?.statusCode;

          if (
            statusCode === (DisconnectReason?.restartRequired ?? 515) ||
            statusCode === 515
          ) {
            entry.status = 'completing_link';
            entry.lastError = '';
            entry.reconnectTimer = setTimeout(() => {
              if (!entry.disposed) startSession(safeId, { method: entry.method }).catch(() => {});
            }, 600);
            return;
          }

          // Only treat explicit WhatsApp logout (401) as permanent session termination.
          // Transient codes (403, 408, 428, 440, 500, 503, 515) KEEP creds & auto-reconnect!
          const loggedOut =
            statusCode === (DisconnectReason?.loggedOut ?? 401) ||
            statusCode === 401;

          if (loggedOut) {
            entry.status = 'logged_out';
            entry.lastError = `WhatsApp logged out (${statusCode}). Scan/pair upya kuunganisha.`;
            try {
              fs.rmSync(sessionDir, { recursive: true, force: true });
            } catch {}
            clearSessionBackup(backupKey(safeId)).catch(() => {});
            if (entry.isRegistered) {
              // Keep metadata record permanently unless admin explicitly deletes it
              await upsertBotSession(safeId, {
                connected: false,
                status: 'logged_out',
                isRegistered: true,
                lastSeenAt: new Date(),
              });
            } else {
              activeSessions.delete(safeId);
            }
            return;
          }

          entry.status = 'reconnecting';
          entry.lastError = `Reconnecting (${statusCode || 'network'})`;
          entry.reconnectAttempts = (entry.reconnectAttempts || 0) + 1;
          const backoffMs = Math.min(30000, 3000 * Math.pow(1.6, Math.min(5, entry.reconnectAttempts - 1)));
          if (entry.isRegistered) {
            await upsertBotSession(safeId, {
              connected: false,
              status: 'reconnecting',
              isRegistered: true,
              lastSeenAt: new Date(),
            });
            entry.reconnectTimer = setTimeout(() => {
              if (!entry.disposed) startSession(safeId, { method: entry.method }).catch(() => {});
            }, Math.round(backoffMs));
          } else {
            // Clean up unregistered abandoned QR/pair attempts after 2 minutes
            entry.reconnectTimer = setTimeout(() => {
              if (!entry.isRegistered && !entry.connected) {
                disposeSession(safeId, false).catch(() => {});
              }
            }, 120000);
          }
        }
      });

      if (typeof attachEvents === 'function') {
        attachEvents(sock, entry);
      }

      return entry;
    })()
      .catch((err) => {
        entry.status = 'error';
        entry.lastError = err.message || 'Connection failed';
        throw err;
      })
      .finally(() => {
        entry.starting = null;
      });

    return entry.starting;
  }

  async function requestPairingForNewSession(rawPhone) {
    const cleanPhone = config.normalizePhone(rawPhone || '');
    if (!cleanPhone || cleanPhone.length < 9 || cleanPhone.length > 15) {
      return {
        status: 400,
        payload: { ok: false, error: 'Weka namba sahihi ya simu (mfano: 255712345678).' },
      };
    }

    const sessionId = generateSessionId();
    try {
      const entry = await startSession(sessionId, { method: 'pair', phone: cleanPhone });
      const ready = await waitForReady(entry, 22000);
      if (!ready || !entry.sock || typeof entry.sock.requestPairingCode !== 'function') {
        await disposeSession(sessionId, false);
        return {
          status: 503,
          payload: {
            ok: false,
            error: 'Muunganisho wa WhatsApp unachukua muda mrefu. Jaribu tena au tumia QR Code.',
          },
        };
      }

      const code = await entry.sock.requestPairingCode(cleanPhone);
      const formatted = String(code || '').match(/.{1,4}/g)?.join('-') || String(code);
      entry.pairingCode = formatted;
      entry.phone = cleanPhone;
      entry.status = 'pairing';
      entry.lastError = '';

      await upsertBotSession(sessionId, {
        phone: cleanPhone,
        method: 'pair',
        status: 'pairing',
        connected: false,
        isRegistered: false,
      });

      const counts = await getCounts();
      return {
        status: 200,
        payload: {
          ok: true,
          sessionId,
          phoneNumber: cleanPhone,
          pairingCode: formatted,
          rawCode: code,
          browserLabel: BROWSER_LABEL,
          totalConnected: counts.totalRegistered,
          activeOnline: counts.activeOnline,
        },
      };
    } catch (err) {
      await disposeSession(sessionId, false).catch(() => {});
      return {
        status: 502,
        payload: {
          ok: false,
          error: 'Imeshindwa kutengeneza pairing code. Hakikisha server iko live kisha jaribu tena.',
          details: err.message,
        },
      };
    }
  }

  async function startOrGetQrSession(existingSessionId = '') {
    const cleanExisting = sanitizeSessionId(existingSessionId);
    let entry = cleanExisting ? activeSessions.get(cleanExisting) : null;

    if (!entry || entry.connected || entry.status === 'logged_out' || entry.status === 'error') {
      const newId = generateSessionId();
      entry = await startSession(newId, { method: 'qr' });
      await upsertBotSession(newId, {
        method: 'qr',
        status: entry.status,
        connected: false,
        isRegistered: false,
      });
    }

    await waitForQr(entry, 7000);
    const counts = await getCounts();
    return {
      status: 200,
      payload: {
        ok: true,
        sessionId: entry.sessionId,
        sessionStatus: entry.status,
        connected: entry.connected,
        qrAvailable: !entry.connected && Boolean(entry.qrDataUrl),
        qrDataUrl: entry.connected ? null : entry.qrDataUrl,
        browserLabel: BROWSER_LABEL,
        totalConnected: counts.totalRegistered,
        activeOnline: counts.activeOnline,
      },
    };
  }

  async function disposeSession(sessionId, removeRecord = true) {
    const safeId = sanitizeSessionId(sessionId);
    if (!safeId) return false;
    const entry = activeSessions.get(safeId);
    if (entry) {
      entry.disposed = true;
      if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
      try {
        if (entry.sock) entry.sock.end(undefined);
      } catch {}
      activeSessions.delete(safeId);
    }
    try {
      const dir = getSessionDir(safeId);
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
    await clearSessionBackup(backupKey(safeId)).catch(() => {});
    if (removeRecord) {
      await deleteBotSession(safeId);
    }
    return true;
  }

  async function getPublicSessionView(sessionId) {
    const safeId = sanitizeSessionId(sessionId);
    if (!safeId) return null;
    const entry = activeSessions.get(safeId);
    if (entry) {
      return {
        sessionId: safeId,
        connected: Boolean(entry.connected),
        status: entry.status,
        method: entry.method,
        name: entry.name || '',
        phoneMasked: entry.phone ? `${entry.phone.slice(0, 5)}***${entry.phone.slice(-2)}` : '',
        qrAvailable: !entry.connected && Boolean(entry.qrDataUrl),
        qrDataUrl: entry.connected ? null : entry.qrDataUrl,
        pairingCode: !entry.connected ? entry.pairingCode || '' : '',
        connectedAt: entry.connectedAt || null,
        lastError: entry.lastError || '',
      };
    }
    const stored = await getBotSession(safeId);
    if (!stored) return null;
    return {
      sessionId: safeId,
      connected: Boolean(stored.connected),
      status: stored.status || 'offline',
      method: stored.method || 'pair',
      name: stored.name || '',
      phoneMasked: stored.phone ? `${stored.phone.slice(0, 5)}***${stored.phone.slice(-2)}` : '',
      qrAvailable: false,
      qrDataUrl: null,
      pairingCode: '',
      connectedAt: stored.connectedAt || null,
      lastError: '',
    };
  }

  async function getCounts(primaryState = null) {
    const stored = await listBotSessions({ onlyRegistered: true });
    const ids = new Set(stored.map((s) => s.sessionId));
    let activeOnline = 0;

    for (const [id, entry] of activeSessions.entries()) {
      if (entry.isRegistered) ids.add(id);
      if (entry.connected) activeOnline += 1;
    }

    let totalRegistered = ids.size;
    if (primaryState?.connected) {
      activeOnline += 1;
      totalRegistered += 1;
    } else if (primaryState?.isRegistered) {
      totalRegistered += 1;
    }

    return { totalRegistered, activeOnline };
  }

  async function listAdminSessions(primaryState = null) {
    const stored = await listBotSessions({ onlyRegistered: true });
    const merged = new Map();

    for (const s of stored) {
      merged.set(s.sessionId, {
        sessionId: s.sessionId,
        phone: s.phone || '',
        name: s.name || config.botName,
        method: s.method || 'pair',
        status: s.status || 'offline',
        connected: false,
        connectedAt: s.connectedAt || s.createdAt || null,
        lastSeenAt: s.lastSeenAt || null,
        isPrimary: false,
      });
    }

    for (const [id, entry] of activeSessions.entries()) {
      if (!entry.isRegistered && !entry.connected) continue;
      merged.set(id, {
        sessionId: id,
        phone: entry.phone || '',
        name: entry.name || config.botName,
        method: entry.method || 'pair',
        status: entry.connected ? 'open' : entry.status || 'reconnecting',
        connected: Boolean(entry.connected),
        connectedAt: entry.connectedAt || null,
        lastSeenAt: entry.lastSeenAt || new Date(),
        isPrimary: false,
      });
    }

    const list = Array.from(merged.values());
    if (primaryState && (primaryState.connected || primaryState.user)) {
      list.unshift({
        sessionId: 'primary',
        phone: primaryState.user?.phone || '',
        name: primaryState.user?.name || config.botName,
        method: primaryState.method || 'primary',
        status: primaryState.connected ? 'open' : primaryState.connectionStatus || 'offline',
        connected: Boolean(primaryState.connected),
        connectedAt: primaryState.connectedAt || null,
        lastSeenAt: new Date(),
        isPrimary: true,
      });
    }

    list.sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      return new Date(b.lastSeenAt || 0) - new Date(a.lastSeenAt || 0);
    });

    const activeOnline = list.filter((s) => s.connected).length;
    return {
      totalRegistered: list.length,
      activeOnline,
      list,
    };
  }

  async function restoreAllRegistered() {
    if (isServerless) return;
    const restoredIds = new Set();
    const stored = await listBotSessions({ onlyRegistered: true });
    for (const row of stored) {
      if (row.status === 'logged_out') continue;
      if (activeSessions.has(row.sessionId)) continue;
      restoredIds.add(row.sessionId);
      startSession(row.sessionId, { method: row.method || 'pair', phone: row.phone || '' }).catch(
        (err) => console.warn(`Could not restore user session ${row.sessionId}:`, err.message)
      );
    }

    // Also scan auth_sessions_multi/ for any registered creds.json not yet indexed
    try {
      if (fs.existsSync(MULTI_SESSIONS_DIR)) {
        const dirs = fs.readdirSync(MULTI_SESSIONS_DIR, { withFileTypes: true });
        for (const d of dirs) {
          if (!d.isDirectory()) continue;
          const sid = sanitizeSessionId(d.name);
          if (!sid || restoredIds.has(sid) || activeSessions.has(sid)) continue;
          const credsFile = path.join(MULTI_SESSIONS_DIR, sid, 'creds.json');
          if (!fs.existsSync(credsFile)) continue;
          try {
            const parsed = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
            if (!parsed?.registered) continue;
            const phone = getBareNumber(parsed?.me?.id || '');
            await upsertBotSession(sid, {
              phone,
              name: parsed?.me?.name || config.botName,
              method: 'pair',
              status: 'reconnecting',
              connected: false,
              isRegistered: true,
            });
            startSession(sid, { method: 'pair', phone }).catch((err) =>
              console.warn(`Could not restore disk session ${sid}:`, err.message)
            );
          } catch {}
        }
      }
    } catch {}
    startSessionWatchdog();
  }

  let watchdogTimer = null;
  function startSessionWatchdog() {
    if (watchdogTimer || isServerless) return;
    watchdogTimer = setInterval(() => {
      for (const [sid, entry] of activeSessions.entries()) {
        if (!entry.isRegistered || entry.disposed || entry.connected || entry.starting) continue;
        if (entry.status === 'logged_out' || entry.reconnectTimer) continue;
        startSession(sid, { method: entry.method || 'pair', phone: entry.phone || '' }).catch(() => {});
      }
    }, 60000);
    if (typeof watchdogTimer.unref === 'function') watchdogTimer.unref();
  }

  function getActiveSockets() {
    const out = [];
    for (const [sid, entry] of activeSessions.entries()) {
      if (entry.connected && entry.sock) {
        out.push({ sessionId: sid, phone: entry.phone || '', sock: entry.sock });
      }
    }
    return out;
  }

  return {
    startSession,
    requestPairingForNewSession,
    startOrGetQrSession,
    disposeSession,
    getPublicSessionView,
    getCounts,
    listAdminSessions,
    getActiveSockets,
    restoreAllRegistered,
    sanitizeSessionId,
  };
}

module.exports = { createMultiSessionManager, sanitizeSessionId };
