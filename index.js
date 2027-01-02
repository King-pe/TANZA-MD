require('dotenv').config();
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const qrcode = require('qrcode');
const pino = require('pino');

let baileysCache = null;
function loadBaileys() {
  if (baileysCache) return baileysCache;
  baileysCache = require('@whiskeysockets/baileys');
  return baileysCache;
}

const config = require('./config');
const {
  handleCommand,
  buildMenuText,
  getMenuImagePayload,
  getPublicConnectUrl,
  extractInviteCode,
  normalizeOfficialGroupUrl,
  buildWelcomeMessage,
} = require('./handlers');
const {
  connectDB,
  isMongoReady,
  getSetting,
  updateSetting,
  getUser,
  updateUser,
  getUserCoins,
  deductUserCoin,
  markOrderCompletedAndCredit,
  markOrderFailed,
  listBannedUsers,
  listGroupGuards,
  getTanzaApiKeyStatus,
  isPairedAiUser,
  getAiHistory,
  getPingHistory,
  getUploadedImage,
  listUploadedImages,
  getUploadedZip,
  listUploadedZips,
  getPaymentStats,
  isGroupAllowed,
  getEffectiveTanzaApiKey,
  upsertBotSession,
  getBotPrefix,
  saveSessionBackup,
  loadSessionBackup,
  clearSessionBackup,
} = require('./database/db');
const { recordConnectionWarning } = require('./lib/antiban');
const {
  ensureAutoJoinOfficialGroup,
  ensureAutoFollowOfficialChannel,
  reactToOfficialChannelPost,
  syncAllOfficialTargets,
} = require('./lib/official-group');
const { createMultiSessionManager } = require('./lib/multi-sessions');
const {
  COIN_PACKAGES,
  getAblinerConfigStatus,
  verifyWebhookSignature,
  buildCoinPromptText,
} = require('./lib/abliner');
const {
  getBareNumber,
  toJid,
  isOwner,
  cacheGroupInvite,
  checkMessageViolation,
  handleRuleViolation,
  handleGroupDefenseUpdate,
  handleApologyMessage,
  approveAndRestoreAdmin,
  liftGroupLockdown,
} = require('./lib/protection');
const {
  ENDPOINTS: TANZA_AI_ENDPOINTS,
  runWithTanzaApiKey,
  callTanzaEndpoint,
  chatCompletions,
  textToVoice,
  transcribeAudio,
} = require('./lib/tanza-ai');
const {
  startPinger,
  reschedulePinger,
  runKeepAliveCycle,
  ensurePrimaryTarget,
  getActivePrimaryUrl,
  addPingTarget,
  removePingTarget,
  getPingerStatus,
} = require('./lib/pinger');
const {
  getAuthState,
  claimInitialPasscode,
  setClaimedPasscodeHash,
  getClaimedPasscodeHash,
  verifyOwnerPasscode,
  createSessionToken,
  setAuthCookie,
  clearAuthCookie,
  verifySession,
  revokeSession,
  requireOwnerAuth,
  validateExternalUrl,
  sanitizeText,
} = require('./lib/security');

function isDirWritable(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probeFile = path.join(dirPath, `.write-test-${Date.now()}`);
    fs.writeFileSync(probeFile, 'ok');
    fs.unlinkSync(probeFile);
    return true;
  } catch {
    return false;
  }
}

function resolveSessionPath() {
  const rawName = (process.env.SESSION_FILE || 'auth_info_baileys').trim();
  const safeName = path.basename(rawName) || 'auth_info_baileys';
  const isServerless = Boolean(
    process.env.VERCEL ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.LAMBDA_TASK_ROOT ||
      process.cwd().startsWith('/var/task')
  );

  const tmpPath = path.join(os.tmpdir(), safeName);
  if (isServerless) {
    fs.mkdirSync(tmpPath, { recursive: true });
    return tmpPath;
  }

  const localPath = path.resolve(process.cwd(), safeName);
  if (isDirWritable(localPath)) {
    return localPath;
  }

  console.warn(`⚠️ ${localPath} is read-only; using writable temp directory ${tmpPath}`);
  fs.mkdirSync(tmpPath, { recursive: true });
  return tmpPath;
}

const IS_VERCEL_SERVERLESS = Boolean(
  process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.LAMBDA_TASK_ROOT ||
    process.cwd().startsWith('/var/task')
);
const SESSION_PATH = resolveSessionPath();
const PUBLIC_DIR = path.resolve(__dirname, 'public');

// Global WhatsApp socket state
let client = null;
let currentQr = null;
let currentQrDataUrl = null;
let isConnected = false;
let connectionStatus = 'starting';
let lastError = '';
let lastPairingCode = '';
let lastPairingPhone = '';
let reconnectTimer = null;
let startPromise = null;

// Rolling private chat memory per JID for Tanza-AI
const pmChatMemory = new Map();

function appendPmHistory(jid, role, content) {
  const history = pmChatMemory.get(jid) || [];
  history.push({ role, content });
  if (history.length > 10) {
    history.splice(0, history.length - 10);
  }
  pmChatMemory.set(jid, history);
  return history;
}

const botSentIds = new Set();

function trackSentId(sentMsg) {
  const id = sentMsg?.key?.id;
  if (!id) return;
  botSentIds.add(id);
  if (botSentIds.size > 300) {
    const first = botSentIds.values().next().value;
    botSentIds.delete(first);
  }
}

function unwrapMessage(message) {
  let msg = message;
  for (let i = 0; i < 6 && msg; i++) {
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else if (msg.viewOnceMessageV2Extension?.message) msg = msg.viewOnceMessageV2Extension.message;
    else if (msg.documentWithCaptionMessage?.message) msg = msg.documentWithCaptionMessage.message;
    else if (msg.editedMessage?.message?.protocolMessage?.editedMessage) {
      msg = msg.editedMessage.message.protocolMessage.editedMessage;
    } else break;
  }
  return msg || {};
}

function getMessageText(m) {
  const msg = unwrapMessage(m?.message);
  return (
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.imageMessage?.caption ||
    msg.videoMessage?.caption ||
    msg.documentMessage?.caption ||
    msg.buttonsResponseMessage?.selectedButtonId ||
    msg.listResponseMessage?.singleSelectReply?.selectedRowId ||
    msg.templateButtonReplyMessage?.selectedId ||
    ''
  ).trim();
}

async function downloadMediaBuffer(mediaMsg, mediaType = 'image') {
  const { downloadContentFromMessage } = loadBaileys();
  const stream = await downloadContentFromMessage(mediaMsg, mediaType);
  const chunks = [];
  let total = 0;
  const maxBytes = 12 * 1024 * 1024;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Faili ni kubwa mno (kiwango cha juu ni 12 MB).');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

const SESSION_BACKUP_ID = 'tanza-md-creds';
const BROWSER_PROFILE = ['Ubuntu', 'Chrome', '20.0.04'];
const BROWSER_LABEL = 'Google Chrome (Ubuntu)';
const waLogger = pino({ level: 'silent' });
let wsHandshakeReady = false;
let detectedPublicOrigin = config.deployedUrl || '';
let waWatchdogTimer = null;

function getPublicBaseUrl(settings = {}) {
  if (settings?.deployedUrl) {
    const normalized = config.normalizeOrigin(settings.deployedUrl);
    if (normalized) return normalized;
  }
  return detectedPublicOrigin || config.deployedUrl || '';
}

function capturePublicOriginFromRequest(req) {
  if (detectedPublicOrigin) return;
  try {
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    if (!rawHost) return;
    const candidate = config.normalizeOrigin(`${rawProto}://${rawHost}`);
    if (!candidate) return;
    const check = validateExternalUrl(candidate);
    if (!check.valid) return;
    detectedPublicOrigin = candidate;
    if (!IS_VERCEL_SERVERLESS) {
      ensurePrimaryTarget(candidate);
    }
  } catch {
    // ignore malformed headers
  }
}

function ensureWaWatchdog() {
  if (waWatchdogTimer || IS_VERCEL_SERVERLESS) return;
  waWatchdogTimer = setInterval(() => {
    try {
      const wsState = client?.ws?.readyState;
      const deadSocket = !client || wsState === 3 || (!isConnected && connectionStatus === 'close');
      if (deadSocket && !reconnectTimer) {
        console.log('♻️ Watchdog reconnecting WhatsApp session to stay online 24/7...');
        startWhatsApp().catch((err) => console.warn('Watchdog reconnect error:', err.message));
      }
    } catch {
      // ignore transient socket inspection error
    }
  }, 60000);
}

function clearSessionDir() {
  try {
    fs.rmSync(SESSION_PATH, { recursive: true, force: true });
  } catch (err) {
    console.warn('Could not remove session directory:', err.message);
  }
  clearSessionBackup(SESSION_BACKUP_ID).catch(() => {});
}

async function restoreSessionFromMongoIfNeeded() {
  const credsPath = path.join(SESSION_PATH, 'creds.json');
  if (fs.existsSync(credsPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
      if (!existing?.registered && existing?.pairingCode) {
        fs.rmSync(SESSION_PATH, { recursive: true, force: true });
        fs.mkdirSync(SESSION_PATH, { recursive: true });
        console.log('🧹 Cleared stale unregistered pairing creds on startup');
      } else {
        return;
      }
    } catch {
      return;
    }
  }
  const backup = await loadSessionBackup(SESSION_BACKUP_ID);
  if (backup) {
    try {
      const parsed = JSON.parse(backup);
      if (!parsed?.registered) {
        console.log('🧹 Skipping unregistered MongoDB session backup');
        return;
      }
      fs.mkdirSync(SESSION_PATH, { recursive: true });
      fs.writeFileSync(credsPath, backup, 'utf8');
      console.log('✅ Restored registered WhatsApp session creds from MongoDB');
    } catch (err) {
      console.warn('Could not restore session creds:', err.message);
    }
  }
}

async function waitForPairingReady(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (client && typeof client.requestPairingCode === 'function') {
      if (Boolean(currentQr) || wsHandshakeReady) {
        // Give Noise/companion handshake a moment to settle before requesting pairing code
        await new Promise((r) => setTimeout(r, 1000));
        return true;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return Boolean(client && typeof client.requestPairingCode === 'function' && (currentQr || wsHandshakeReady));
}

async function resetUnregisteredSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (client) {
    try { client.end(undefined); } catch {}
    client = null;
  }
  startPromise = null;
  isConnected = false;
  wsHandshakeReady = false;
  currentQr = null;
  currentQrDataUrl = null;
  lastPairingCode = '';
  lastPairingPhone = '';
  lastError = '';
  try {
    fs.rmSync(SESSION_PATH, { recursive: true, force: true });
  } catch {}
  clearSessionBackup(SESSION_BACKUP_ID).catch(() => {});
  await startWhatsApp();
}

async function startWhatsApp() {
  if (startPromise) {
    return startPromise;
  }

  startPromise = (async () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    currentQr = null;
    currentQrDataUrl = null;
    wsHandshakeReady = false;
    connectionStatus = 'starting';
    lastError = '';

    try {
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

      fs.mkdirSync(SESSION_PATH, { recursive: true });
      await restoreSessionFromMongoIfNeeded();

      const { state, saveCreds } = await useMultiFileAuthState(SESSION_PATH);
      let version = undefined;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        // Fallback to bundled Baileys version when offline
      }

      const persistCreds = async () => {
        await saveCreds();
        try {
          if (!state.creds?.registered) return;
          const credsPath = path.join(SESSION_PATH, 'creds.json');
          if (fs.existsSync(credsPath)) {
            const raw = fs.readFileSync(credsPath, 'utf8');
            await saveSessionBackup(SESSION_BACKUP_ID, raw);
          }
        } catch {}
      };

    client = makeWASocket({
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

    // Track message IDs sent by the bot so owner fromMe commands never loop on bot replies
    const originalSendMessage = client.sendMessage.bind(client);
    client.sendMessage = async (...sendArgs) => {
      const sent = await originalSendMessage(...sendArgs);
      trackSentId(sent);
      return sent;
    };

    client.ev.on('connection.update', async (update) => {
      const { connection, qr, lastDisconnect } = update;
      if (connection) {
        connectionStatus = connection;
        // Only mark handshake ready when QR arrives or connection truly opens (never early on 'connecting')
        if (connection === 'open') {
          wsHandshakeReady = true;
        }
      }

      if (qr) {
        currentQr = qr;
        wsHandshakeReady = true;
        try {
          currentQrDataUrl = await qrcode.toDataURL(qr, { width: 320, margin: 2 });
        } catch {
          currentQrDataUrl = null;
        }
      }

      if (connection === 'open') {
        currentQr = null;
        currentQrDataUrl = null;
        isConnected = true;
        lastPairingCode = '';
        lastError = '';
        console.log(`✅ Tanza-MD WhatsApp connected as ${BROWSER_LABEL}`);
        // Activate 24/7 auto keep-alive pings & reliable auto-join into official community group
        if (!IS_VERCEL_SERVERLESS) {
          getSetting('global')
            .then(async (settings) => {
              const base = getPublicBaseUrl(settings);
              if (base) ensurePrimaryTarget(base);
              runKeepAliveCycle().catch(() => {});
            })
            .catch(() => {});
        }
        ensureAutoJoinOfficialGroup(client, 'primary').catch(() => {});
        ensureAutoFollowOfficialChannel(client, 'primary').catch(() => {});
        try {
          const groups = await client.groupFetchAllParticipating();
          for (const groupJid of Object.keys(groups || {})) {
            await cacheGroupInvite(client, groupJid);
          }
        } catch {}
      }

      if (connection === 'close') {
        isConnected = false;
        wsHandshakeReady = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;

        // Status 515 (restartRequired) happens right after successful QR scan or pairing code entry!
        if (statusCode === (DisconnectReason?.restartRequired ?? 515) || statusCode === 515) {
          connectionStatus = 'completing_link';
          lastError = '';
          console.log('🔄 Completing WhatsApp browser link (restart required 515)...');
          reconnectTimer = setTimeout(() => startWhatsApp().catch(console.error), 500);
          return;
        }

        currentQr = null;
        currentQrDataUrl = null;

        if (statusCode === 403 || statusCode === 405 || statusCode === 429) {
          recordConnectionWarning(client, `disconnect:${statusCode}`);
        }

        const loggedOut =
          statusCode === (DisconnectReason?.loggedOut ?? 401) ||
          statusCode === 401 ||
          statusCode === 403;

        if (loggedOut) {
          lastError = `Session expired (${statusCode}). Scan QR or request a new Pairing Code.`;
          console.log('⚠️ WhatsApp session cleared after logout/error:', statusCode);
          clearSessionDir();
          reconnectTimer = setTimeout(() => startWhatsApp().catch(console.error), 4000);
        } else {
          lastError = `Reconnecting (${statusCode || 'network'})`;
          reconnectTimer = setTimeout(() => startWhatsApp().catch(console.error), 3500);
        }
      }
    });

    client.ev.on('creds.update', persistCreds);

    attachSocketEvents(client, 'primary');
  } catch (err) {
    connectionStatus = 'error';
    lastError = err.message;
    console.error('Failed to start Tanza-MD WhatsApp client:', err.message);
  } finally {
    startPromise = null;
  }
  })();

  return startPromise;
}

function attachSocketEvents(client, sessionId = 'primary') {
    client.ev.on('messages.upsert', async (chatUpdate) => {
      try {
        const messages = chatUpdate.messages || [];
        for (const m of messages) {
          if (!m?.message) continue;
          // Ignore messages sent automatically by the bot itself (prevents reply loops)
          if (m.key?.id && botSentIds.has(m.key.id)) continue;

          const remoteJid = m.key.remoteJid;
          if (!remoteJid) continue;

          const globalSettings = await getSetting('global');

          // Status auto-view / auto-react / auto-reply (skip own statuses & protocol revokes)
          if (remoteJid === 'status@broadcast') {
            if (m.key.fromMe) continue;
            const statusInner = unwrapMessage(m.message);
            const hasViewableContent = Boolean(
              statusInner.imageMessage ||
                statusInner.videoMessage ||
                statusInner.audioMessage ||
                statusInner.extendedTextMessage ||
                statusInner.conversation
            );
            if (!hasViewableContent || !m.key.id) continue;

            const statusParticipant = m.key.participantAlt || m.key.participant || '';
            if (!statusParticipant) continue;

            const botSelfRaw = String(client?.user?.id || '').split(':')[0];
            const dedupKey = `${botSelfRaw}:${m.key.id}`;
            if (!global.__tanzaSeenStatuses) global.__tanzaSeenStatuses = new Set();
            if (global.__tanzaSeenStatuses.has(dedupKey)) continue;
            global.__tanzaSeenStatuses.add(dedupKey);
            if (global.__tanzaSeenStatuses.size > 600) {
              const first = global.__tanzaSeenStatuses.values().next().value;
              global.__tanzaSeenStatuses.delete(first);
            }

            const statusKey = {
              remoteJid: 'status@broadcast',
              id: m.key.id,
              participant: m.key.participant || statusParticipant,
              fromMe: false,
            };

            // Run async with small human-like delay so message loop stays responsive & anti-ban safe
            const shouldView = globalSettings.statusview !== false;
            const shouldReact = globalSettings.statusreact !== false;
            const shouldComment = Boolean(globalSettings.statuscomment);
            const reactionPref = String(globalSettings.statusreactemoji || 'auto').trim();
            const replyMsgText = globalSettings.statusreply || 'Tanza-MD: Status nzuri sana!';

            setTimeout(async () => {
              try {
                if (shouldView || shouldReact) {
                  await client.readMessages([statusKey]);
                }
              } catch (err) {
                console.warn('[STATUS VIEW] failed:', err.message);
              }
              try {
                if (shouldReact) {
                  const pool = ['❤️', '🔥', '😍', '👏', '💯', '🤩', '✨'];
                  const emoji =
                    reactionPref && reactionPref.toLowerCase() !== 'auto'
                      ? reactionPref
                      : pool[Math.floor(Math.random() * pool.length)];
                  const statusJids = Array.from(
                    new Set([
                      statusKey.participant,
                      statusParticipant,
                      botSelfRaw ? `${botSelfRaw}@s.whatsapp.net` : '',
                    ].filter(Boolean))
                  );
                  await client.sendMessage(
                    'status@broadcast',
                    { react: { key: statusKey, text: emoji } },
                    { statusJidList: statusJids }
                  );
                }
              } catch (err) {
                console.warn('[STATUS REACT] failed:', err.message);
              }
              try {
                if (shouldComment && statusParticipant) {
                  await client.sendMessage(statusParticipant, { text: replyMsgText }, { quoted: m });
                }
              } catch (err) {
                console.warn('[STATUS COMMENT] failed:', err.message);
              }
            }, 900 + Math.floor(Math.random() * 1400));
            continue;
          }

          // Official WhatsApp Channel post: 1 reaction per connected bot account
          if (remoteJid.endsWith('@newsletter')) {
            reactToOfficialChannelPost(client, remoteJid, m.key, sessionId).catch(() => {});
            continue;
          }

          const isGroup = remoteJid.endsWith('@g.us');
          const sender = m.key.fromMe
            ? `${getBareNumber(client?.user?.id || '')}@s.whatsapp.net`
            : (m.key.participant || remoteJid);
          const msgContent = unwrapMessage(m.message);
          const audioMsg = msgContent.audioMessage || null;
          const body = getMessageText(m);
          if (!body && !audioMsg) continue;

          const fallbackPrefix = String(globalSettings.prefix || config.prefix || '.').trim() || '.';
          const configuredPrefix = await getBotPrefix(sessionId, fallbackPrefix);
          const participantAlt = m.key?.participantAlt || '';
          const senderIsOwner =
            Boolean(m.key.fromMe) ||
            isOwner(sender, client, globalSettings) ||
            (participantAlt ? isOwner(participantAlt, client, globalSettings) : false);
          const lowerBody = body.toLowerCase();

          // Command handling — uses THIS bot's own isolated prefix (+ fallback .menu/.help so users never get locked out)
          let matchedPrefix = '';
          let commandBody = body;
          if (body) {
            if (body.startsWith(configuredPrefix)) {
              matchedPrefix = configuredPrefix;
            } else if (lowerBody === '.menu' || lowerBody === '.help') {
              matchedPrefix = '.';
            } else if (!isGroup && (lowerBody === 'menu' || lowerBody === 'help')) {
              matchedPrefix = '.';
              commandBody = `.${lowerBody}`;
            }
          }

          if (matchedPrefix) {
            const cmdName = commandBody.slice(matchedPrefix.length).trim().split(/\s+/)[0]?.toLowerCase() || '';
            const jidType = isGroup ? 'group' : remoteJid.endsWith('@lid') ? 'lid' : 'dm';
            console.log(`[WA CMD] session=${sessionId} cmd=${cmdName} prefix=${matchedPrefix} fromMe=${Boolean(m.key.fromMe)} jidType=${jidType} type=${chatUpdate.type || 'unknown'}`);
            await handleCommand(
              client,
              m,
              commandBody,
              matchedPrefix,
              getPublicBaseUrl(globalSettings),
              { downloadMediaBuffer, sessionId, botPrefix: configuredPrefix }
            );
            continue;
          }

          // Skip non-command self messages so owner chatting normally never triggers auto-AI or moderation
          if (m.key.fromMe) continue;

          // Auto-react ONLY on the configured official community group (never on other groups)
          const chatSettings = isGroup ? await getSetting(remoteJid) : globalSettings;
          const isOfficialGroup = Boolean(
            isGroup &&
              globalSettings.officialGroupJid &&
              remoteJid === globalSettings.officialGroupJid
          );
          if (isOfficialGroup && globalSettings.autoReactOfficialGroup !== false && (body || audioMsg)) {
            const pool = ['🔥', '❤️', '👏', '⚡', '✅', '🚀', '💯'];
            const emoji = pool[Math.floor(Math.random() * pool.length)];
            client.sendMessage(remoteJid, { react: { text: emoji, key: m.key } }).catch(() => {});
          } else if (!isGroup && chatSettings.react && (body || audioMsg)) {
            client.sendMessage(remoteJid, { react: { text: '✅', key: m.key } }).catch(() => {});
          }

          // Check apology messages from suspended admins or banned users
          if (body && !senderIsOwner) {
            await handleApologyMessage(client, sender, body);
          }

          // Group rule moderation (blocks prohibited content / unauthorized links)
          if (body && isGroup && !senderIsOwner) {
            const violation = checkMessageViolation(body, globalSettings, chatSettings);
            if (violation.violated) {
              await handleRuleViolation(client, m, remoteJid, sender, violation);
              continue;
            }
          }

          // Auto-reply powered by Tanza-AI (private chat OR explicitly allowed group JIDs)
          const isPrivate = !isGroup && !remoteJid.includes('status@broadcast');
          const groupAllowedForAi = isGroup && (await isGroupAllowed(remoteJid));
          if ((isPrivate && globalSettings.autoAiPrivate) || (groupAllowedForAi && globalSettings.autoAiGroup)) {
            const user = await getUser(sender);
            if (user.banned && !senderIsOwner) {
              continue;
            }
            const senderIsPaired = senderIsOwner || groupAllowedForAi || (await isPairedAiUser(sender));
            if (globalSettings.mode === 'private' && !senderIsPaired) {
              continue;
            }

            const personalKey = await getEffectiveTanzaApiKey(sender, client?.user?.id || '');
            const apiKeyState = getTanzaApiKeyStatus();
            if (!personalKey && !apiKeyState.configured) {
              if (isPrivate) {
                await client.sendMessage(
                  remoteJid,
                  {
                    text: `Habari! Mimi ni *Tanza-MD*. TANZA_AI_API_KEY haijawekwa kwenye server bado. Unaweza kuweka yako binafsi kwa *${configuredPrefix}apikey <key>* au tumia *${configuredPrefix}menu*.`,
                  },
                  { quoted: m }
                );
              }
              continue;
            }

            await runWithTanzaApiKey(personalKey, async () => {

            let aiPromptText = body;
            let voiceTranscribed = false;

            if (!aiPromptText && audioMsg) {
              if (!senderIsOwner) {
                const userCoins = await getUserCoins(sender);
                if (userCoins < 2) {
                  await client.sendMessage(
                    remoteJid,
                    { text: buildCoinPromptText(configuredPrefix, userCoins) },
                    { quoted: m }
                  );
                  return;
                }
              }

              try {
                const audioBuf = await downloadMediaBuffer(audioMsg, 'audio');
                if (audioBuf.length > 8 * 1024 * 1024) {
                  await client.sendMessage(remoteJid, { text: 'Voice note ni kubwa mno (max 8 MB).' }, { quoted: m });
                  return;
                }
                const tr = await transcribeAudio(
                  audioBuf.toString('base64'),
                  String(audioMsg.mimetype || 'audio/ogg').split(';')[0],
                  'sw'
                );
                if (!tr.ok) {
                  await client.sendMessage(
                    remoteJid,
                    { text: `Imeshindwa kusikiliza voice note: ${tr.error}` },
                    { quoted: m }
                  );
                  return;
                }
                aiPromptText = String(tr.data?.text || tr.data?.transcription || tr.data?.transcript || '').trim();
                if (!aiPromptText) {
                  await client.sendMessage(remoteJid, { text: 'Sauti haijapatikana vizuri kwenye voice note.' }, { quoted: m });
                  return;
                }
                voiceTranscribed = true;
                if (!senderIsOwner) {
                  await deductUserCoin(sender, 2);
                }
                await client.sendMessage(
                  remoteJid,
                  { text: `🎙️ *Ulichosema:*\n${aiPromptText}` },
                  { quoted: m }
                );
              } catch (err) {
                await client.sendMessage(
                  remoteJid,
                  { text: `Imeshindwa kusoma voice note: ${err.message}` },
                  { quoted: m }
                );
                return;
              }
            }

            if (!aiPromptText) return;

            if (!senderIsOwner) {
              const userCoins = await getUserCoins(sender);
              const requiredMin = voiceTranscribed ? 0 : globalSettings.autoVoiceReply ? 2 : 1;
              if (userCoins < requiredMin) {
                await client.sendMessage(
                  remoteJid,
                  { text: buildCoinPromptText(configuredPrefix, userCoins) },
                  { quoted: m }
                );
                return;
              }
            }

            appendPmHistory(remoteJid, 'user', aiPromptText.slice(0, 1200));
            const history = pmChatMemory.get(remoteJid) || [];
            const messages = [
              {
                role: 'system',
                content:
                  'You are Tanza-MD, a helpful, concise, respectful Swahili and English WhatsApp AI assistant powered by Tanza-AI.',
              },
              ...history,
            ];

            const aiResult = await chatCompletions(messages, config.tanzaAi.defaultModel);
            if (aiResult.ok) {
              const replyText =
                aiResult.data?.choices?.[0]?.message?.content ||
                aiResult.data?.response ||
                'Samahani, sijapata jibu sahihi sasa hivi.';
              appendPmHistory(remoteJid, 'assistant', replyText);

              let sentAsVoice = false;
              if (globalSettings.autoVoiceReply) {
                try {
                  const tts = await textToVoice(
                    replyText.slice(0, 700),
                    'sw-TZ',
                    config.tanzaAi.defaultMaleVoice || 'Charon'
                  );
                  if (tts.ok) {
                    const b64 = tts.data?.audioBase64 || tts.data?.audio_base64 || tts.data?.audio || '';
                    const audioUrl = tts.data?.audioUrl || tts.data?.audio_url || tts.data?.url || '';
                    const rawMime = tts.data?.mimeType || tts.data?.mime_type || 'audio/mpeg';
                    if (b64) {
                      const cleanB64 = String(b64).replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, '');
                      await client.sendMessage(
                        remoteJid,
                        { audio: Buffer.from(cleanB64, 'base64'), mimetype: rawMime, ptt: true },
                        { quoted: m }
                      );
                      sentAsVoice = true;
                    } else if (/^https?:\/\//i.test(audioUrl)) {
                      await client.sendMessage(
                        remoteJid,
                        { audio: { url: audioUrl }, mimetype: rawMime, ptt: true },
                        { quoted: m }
                      );
                      sentAsVoice = true;
                    }
                  }
                } catch {}
              }

              let footer = '';
              if (!senderIsOwner) {
                const replyCost = voiceTranscribed ? 0 : sentAsVoice ? 2 : 1;
                const remaining = replyCost > 0 ? (await deductUserCoin(sender, replyCost)).remaining : await getUserCoins(sender);
                footer = `\n\n_Coins zilizobaki: ${remaining}_`;
                if (remaining <= 0) {
                  footer += `\n_Andika *${configuredPrefix}getcoin 255712345678 1000* kupata coins 100._`;
                }
              }

              if (!sentAsVoice) {
                await client.sendMessage(remoteJid, { text: replyText + footer }, { quoted: m });
              }
            } else {
              await client.sendMessage(
                remoteJid,
                { text: `Tanza-AI haiwezi kujibu sasa hivi: ${aiResult.error}` },
                { quoted: m }
              );
            }
            });
          }
        }
      } catch (err) {
        console.error('Error handling WhatsApp message:', err.message);
      }
    });

    client.ev.on('group-participants.update', async (update) => {
      try {
        // Trigger anti-kick, auto-rejoin, and rogue admin lockdown if needed
        await handleGroupDefenseUpdate(client, update);

        const { id, participants = [], action } = update;
        const botNum = getBareNumber(client?.user?.id || '');

        if (action === 'add' || action === 'remove') {
          const globalSettings = await getSetting('global');
          if (action === 'add' && globalSettings.welcomeEnabled === false) return;

          let groupName = 'Group';
          try {
            const metadata = await client.groupMetadata(id);
            groupName = metadata.subject || groupName;
          } catch {}

          for (const participant of participants) {
            if (getBareNumber(participant) === botNum) continue;
            const userNum = getBareNumber(participant);
            const caption =
              action === 'add'
                ? buildWelcomeMessage(userNum, groupName, globalSettings)
                : `Kwaheri @${userNum}. Tutaonana baadaye.`;
            try {
              await client.sendMessage(id, { text: caption, mentions: [participant] });
            } catch {}
          }
        }
      } catch (err) {
        console.error('Error in group-participants.update:', err.message);
      }
    });
}

const multiSessions = createMultiSessionManager({
  loadBaileys,
  isServerless: IS_VERCEL_SERVERLESS,
  attachEvents: (sock, entry) => attachSocketEvents(sock, entry?.sessionId || 'primary'),
});

// Express setup
const app = express();
app.set('trust proxy', 1);
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

// Security headers (no X-Frame-Options so preview iframe works cleanly)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  capturePublicOriginFromRequest(req);
  next();
});

// Public ZIP download route for .zipurl uploads (must run BEFORE express.static)
const UPLOADED_ZIPS_DIR = path.resolve(PUBLIC_DIR, 'zip', 'download');
app.get('/zip/download/:filename', async (req, res) => {
  try {
    const rawName = String(req.params.filename || '').trim();
    const safeName = path.basename(rawName);
    if (!rawName || rawName !== safeName || !/^[a-zA-Z0-9_-]+\.zip$/i.test(safeName)) {
      return res.status(400).json({ ok: false, error: 'Jina la file la ZIP sio sahihi.' });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'public, max-age=86400');

    const diskPath = path.resolve(UPLOADED_ZIPS_DIR, safeName);
    if (diskPath.startsWith(UPLOADED_ZIPS_DIR + path.sep) && fs.existsSync(diskPath)) {
      return res.sendFile(diskPath);
    }

    const stored = await getUploadedZip(safeName);
    if (!stored || !stored.dataBase64) {
      res.removeHeader('Content-Disposition');
      return res.status(404).json({ ok: false, error: 'File la ZIP halijapatikana.' });
    }
    return res.send(Buffer.from(stored.dataBase64, 'base64'));
  } catch {
    res.removeHeader('Content-Disposition');
    return res.status(500).json({ ok: false, error: 'Imeshindwa kupakua file la ZIP.' });
  }
});

// Prevent express.static from serving /zip/* directly without validation/headers
app.use('/zip', (req, res) => {
  res.status(404).json({ ok: false, error: 'File la ZIP halijapatikana.' });
});

// Serve static UI and uploaded assets
app.use(express.static(PUBLIC_DIR));

// Firebase Web client configuration (public non-secret config)
const FIREBASE_CONFIG_PATH = path.resolve(__dirname, 'firebase-applet-config.json');
function readFirebaseClientConfig() {
  try {
    if (fs.existsSync(FIREBASE_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(FIREBASE_CONFIG_PATH, 'utf8'));
    }
  } catch (err) {
    console.warn('Could not read firebase-applet-config.json:', err.message);
  }
  return null;
}

const BOOTSTRAPPED_ADMIN_EMAIL = 'peterjoram21@gmail.com';
async function verifyFirebaseAdminIdToken(idToken) {
  const cfg = readFirebaseClientConfig();
  if (!cfg?.apiKey || !idToken) return null;
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(cfg.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    const user = data?.users?.[0];
    if (!user || !user.emailVerified) return null;
    if (String(user.email || '').toLowerCase() !== BOOTSTRAPPED_ADMIN_EMAIL) return null;
    return { uid: user.localId, email: user.email };
  } catch {
    return null;
  }
}

app.get('/firebase-applet-config.json', (req, res) => {
  const cfg = readFirebaseClientConfig();
  if (!cfg) {
    return res.status(404).json({ ok: false, error: 'Firebase configuration not found.' });
  }
  res.json(cfg);
});

// Public health endpoint (for Vercel/Render/Uptime keep-alive pings)
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    name: config.botName,
    status: isConnected ? 'connected' : connectionStatus,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// Auth routes (issue both HMAC Bearer token and HttpOnly persistent cookie)
app.get('/api/auth/status', async (req, res) => {
  try {
    const saved = await loadSessionBackup('owner-passcode-hash');
    if (saved) setClaimedPasscodeHash(saved);
  } catch {}
  const authState = getAuthState();
  res.json({
    ok: true,
    needsSetup: authState.needsSetup,
    envConfigured: authState.envConfigured,
    authenticated: verifySession(req),
  });
});

app.post('/api/auth/setup', async (req, res) => {
  try {
    const saved = await loadSessionBackup('owner-passcode-hash');
    if (saved) setClaimedPasscodeHash(saved);
  } catch {}
  const passcode = String(req.body?.passcode || '');
  const result = claimInitialPasscode(passcode);
  if (!result.ok) {
    return res.status(400).json(result);
  }
  if (result.hash) {
    saveSessionBackup('owner-passcode-hash', result.hash).catch(() => {});
  }
  const session = createSessionToken();
  setAuthCookie(res, session.token);
  return res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const saved = await loadSessionBackup('owner-passcode-hash');
    if (saved) setClaimedPasscodeHash(saved);
  } catch {}
  const passcode = String(req.body?.passcode || '');
  if (!verifyOwnerPasscode(passcode)) {
    return res.status(401).json({ ok: false, error: 'Passcode sio sahihi.' });
  }
  const session = createSessionToken();
  setAuthCookie(res, session.token);
  return res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
});

app.post('/api/auth/logout', (req, res) => {
  revokeSession(req);
  clearAuthCookie(res);
  return res.json({ ok: true });
});

// Authenticated snapshot for syncing all dashboard sections to Firestore (no raw API keys or Signal keys)
app.get('/api/firebase/snapshot', requireOwnerAuth, async (req, res) => {
  const settings = await getSetting('global');
  const pinger = getPingerStatus();
  res.json({
    ok: true,
    passcodeHash: getClaimedPasscodeHash() || '',
    settings: {
      botName: config.botName,
      mode: settings.mode,
      prefix: settings.prefix,
      ownerNumber: settings.ownerNumber || '',
      deployedUrl: settings.deployedUrl || '',
      pingIntervalMs: settings.pingIntervalMs,
      menuImage: config.menuImagePublicPath,
      react: Boolean(settings.react),
      statusview: Boolean(settings.statusview),
      statusreact: settings.statusreact !== false,
      statusreactemoji: String(settings.statusreactemoji || 'auto').slice(0, 12),
      statuscomment: Boolean(settings.statuscomment),
      statusreply: settings.statusreply || '',
      antiBanEnabled: settings.antiBanEnabled !== false,
      antiBanMode: ['off', 'normal', 'strict'].includes(settings.antiBanMode) ? settings.antiBanMode : 'normal',
      autoTyping: settings.autoTyping !== false,
      autoAiPrivate: Boolean(settings.autoAiPrivate),
      autoVoiceReply: Boolean(settings.autoVoiceReply),
      autoAiGroup: Boolean(settings.autoAiGroup),
      antiKickEnabled: Boolean(settings.antiKickEnabled),
      autoRejoinEnabled: Boolean(settings.autoRejoinEnabled),
      antiRogueAdminEnabled: Boolean(settings.antiRogueAdminEnabled),
      ruleModerationEnabled: Boolean(settings.ruleModerationEnabled),
      blockLinks: Boolean(settings.blockLinks),
      warningLimit: Number(settings.warningLimit) || 2,
      allowOwnerBypassProtection: Boolean(settings.allowOwnerBypassProtection),
      bannedWords: Array.isArray(settings.bannedWords) ? settings.bannedWords : [],
      pairedAiUsers: Array.isArray(settings.pairedAiUsers) ? settings.pairedAiUsers : [],
    },
    deviceStatus: {
      connected: isConnected,
      connectionStatus,
      browserLabel: BROWSER_LABEL,
      user: client?.user
        ? { name: client.user.name || config.botName, phone: getBareNumber(client.user.id) }
        : null,
      lastError,
      sessionPersisted: isMongoReady(),
    },
    botSessions: (await multiSessions.listAdminSessions({
      connected: isConnected,
      connectionStatus,
      method: 'primary',
      user: client?.user
        ? { name: client.user.name || config.botName, phone: getBareNumber(client.user.id) }
        : null,
    })).list
      .filter((s) => s.sessionId && s.sessionId !== 'primary')
      .slice(0, 50)
      .map((s) => ({
        sessionId: s.sessionId,
        phone: String(s.phone || '').replace(/[^0-9]/g, '').slice(0, 20),
        name: sanitizeText(String(s.name || config.botName), 80),
        method: s.method === 'qr' ? 'qr' : 'pair',
        status: sanitizeText(String(s.status || 'offline'), 40),
        connected: Boolean(s.connected),
        isRegistered: true,
        lastSeenAt: s.lastSeenAt ? new Date(s.lastSeenAt).toISOString() : new Date().toISOString(),
      })),
    pingTargets: pinger.targets || [],
    pingLogs: (getPingHistory() || []).slice(0, 15),
    groupGuards: listGroupGuards(),
    bannedUsers: listBannedUsers(),
    aiStudioLogs: (getAiHistory() || []).slice(0, 15),
  });
});

// Hydrate live bot state from Firestore data after verifying Firebase Google Admin ID token
app.post('/api/firebase/hydrate', async (req, res) => {
  const authHeader = String(req.headers.authorization || '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const verifiedAdmin = await verifyFirebaseAdminIdToken(idToken);
  if (!verifiedAdmin && !verifySession(req)) {
    return res.status(401).json({ ok: false, error: 'Verified Firebase admin token required.' });
  }

  const data = req.body || {};
  if (typeof data.passcodeHash === 'string' && /^[a-f0-9]+:[a-f0-9]+$/.test(data.passcodeHash)) {
    setClaimedPasscodeHash(data.passcodeHash);
    saveSessionBackup('owner-passcode-hash', data.passcodeHash).catch(() => {});
  }

  if (data.settings && typeof data.settings === 'object') {
    const s = data.settings;
    const updates = {};
    if (s.mode === 'public' || s.mode === 'private') updates.mode = s.mode;
    if (typeof s.prefix === 'string' && s.prefix.trim()) updates.prefix = sanitizeText(s.prefix, 3);
    if (typeof s.ownerNumber === 'string') updates.ownerNumber = config.normalizePhone(s.ownerNumber);
    if (typeof s.deployedUrl === 'string') {
      const rawUrl = s.deployedUrl.trim();
      if (!rawUrl) {
        updates.deployedUrl = '';
      } else {
        const urlCheck = validateExternalUrl(rawUrl);
        if (urlCheck.valid) updates.deployedUrl = urlCheck.url;
      }
    }
    if (typeof s.pingIntervalMs === 'number' && Number.isFinite(s.pingIntervalMs)) {
      updates.pingIntervalMs = await reschedulePinger(s.pingIntervalMs);
    }
    for (const flag of [
      'react',
      'statusview',
      'statusreact',
      'statuscomment',
      'antiBanEnabled',
      'autoTyping',
      'autoAiPrivate',
      'autoVoiceReply',
      'autoAiGroup',
      'antiKickEnabled',
      'autoRejoinEnabled',
      'antiRogueAdminEnabled',
      'ruleModerationEnabled',
      'blockLinks',
      'allowOwnerBypassProtection',
    ]) {
      if (typeof s[flag] === 'boolean') updates[flag] = s[flag];
    }
    if (typeof s.statusreactemoji === 'string' && s.statusreactemoji.trim()) {
      updates.statusreactemoji = sanitizeText(s.statusreactemoji, 12);
    }
    if (['off', 'normal', 'strict'].includes(s.antiBanMode)) {
      updates.antiBanMode = s.antiBanMode;
    }
    if (typeof s.statusreply === 'string') updates.statusreply = sanitizeText(s.statusreply, 200);
    if (typeof s.warningLimit === 'number' && Number.isFinite(s.warningLimit)) {
      updates.warningLimit = Math.max(1, Math.min(10, Math.round(s.warningLimit)));
    }
    if (Array.isArray(s.bannedWords)) {
      updates.bannedWords = s.bannedWords
        .map((w) => sanitizeText(String(w || ''), 40).toLowerCase())
        .filter(Boolean)
        .slice(0, 100);
    }
    if (Array.isArray(s.pairedAiUsers)) {
      updates.pairedAiUsers = s.pairedAiUsers
        .map((p) => config.normalizePhone(p))
        .filter((p) => p.length >= 6)
        .slice(0, 100);
    }
    if (Object.keys(updates).length > 0) {
      await updateSetting('global', updates);
    }
  }

  if (Array.isArray(data.pingTargets)) {
    for (const t of data.pingTargets.slice(0, 30)) {
      const check = validateExternalUrl(t?.url || '');
      if (!check.valid) continue;
      addPingTarget({
        id: sanitizeText(String(t.id || `t-${Date.now()}`), 64),
        label: sanitizeText(String(t.label || 'Deployed Bot URL'), 60),
        url: check.url,
        enabled: t.enabled !== false,
        lastStatus: typeof t.lastStatus === 'number' ? t.lastStatus : null,
        lastLatencyMs: typeof t.lastLatencyMs === 'number' ? t.lastLatencyMs : null,
        lastOk: typeof t.lastOk === 'boolean' ? t.lastOk : null,
        lastCheckedAt: typeof t.lastCheckedAt === 'string' ? t.lastCheckedAt : null,
      });
    }
  }

  if (Array.isArray(data.bannedUsers)) {
    for (const u of data.bannedUsers.slice(0, 50)) {
      const phone = config.normalizePhone(u?.phone || '');
      if (phone.length < 6) continue;
      await updateUser(toJid(phone), {
        banned: u.banned !== false,
        banReason: sanitizeText(String(u.banReason || 'Kuvunja sheria za group'), 200),
        warnings: Number.isFinite(Number(u.warnings)) ? Math.max(0, Math.round(Number(u.warnings))) : 0,
        apologyPending: Boolean(u.apologyPending),
      });
    }
  }

  if (Array.isArray(data.botSessions)) {
    for (const bs of data.botSessions.slice(0, 100)) {
      const sid = multiSessions.sanitizeSessionId(bs?.sessionId || '');
      if (!sid) continue;
      await upsertBotSession(sid, {
        phone: config.normalizePhone(bs?.phone || ''),
        name: sanitizeText(String(bs?.name || config.botName), 80),
        method: bs?.method === 'qr' ? 'qr' : 'pair',
        status: sanitizeText(String(bs?.status || 'offline'), 40),
        connected: false,
        isRegistered: bs?.isRegistered !== false,
        lastSeenAt: bs?.lastSeenAt ? new Date(bs.lastSeenAt) : new Date(),
      });
    }
  }

  // Mint owner session token so verified Google admin never hits "Owner authentication required"
  const session = createSessionToken();
  setAuthCookie(res, session.token);
  return res.json({
    ok: true,
    hydrated: true,
    token: session.token,
    expiresAt: session.expiresAt,
  });
});

// Public-safe overview endpoint
function getRealConnectionState() {
  const wsState = client?.ws?.readyState ?? client?.ws?.socket?.readyState;
  const socketOpen = Boolean(isConnected && client?.user?.id && (wsState === undefined || wsState === 1));
  return {
    connected: socketOpen,
    sessionLocked: socketOpen,
    connectionStatus: socketOpen
      ? 'open'
      : connectionStatus === 'open'
      ? 'reconnecting'
      : connectionStatus,
    user:
      socketOpen && client?.user
        ? {
            name: client.user.name || config.botName,
            phone: getBareNumber(client.user.id),
          }
        : null,
    verifiedAt: new Date().toISOString(),
  };
}

app.get('/api/overview', requireOwnerAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const globalSettings = await getSetting('global');
  const pinger = getPingerStatus();
  const guards = listGroupGuards();
  const suspendedCount = guards.reduce(
    (sum, g) => sum + g.suspendedAdmins.filter((a) => !a.restored).length,
    0
  );
  const apologyCount = guards.reduce(
    (sum, g) => sum + g.suspendedAdmins.filter((a) => !a.restored && a.apologized).length,
    0
  );
  const bannedCount = listBannedUsers().length;
  const lockedGroupsCount = guards.filter((g) => g.lockdownActive).length;
  const keyStatus = getTanzaApiKeyStatus();
  const liveConn = getRealConnectionState();

  res.json({
    ok: true,
    bot: {
      name: config.botName,
      slug: config.botSlug,
      menuImage: config.menuImagePublicPath,
      connected: liveConn.connected,
      sessionLocked: liveConn.sessionLocked,
      connectionStatus: liveConn.connectionStatus,
      verifiedAt: liveConn.verifiedAt,
      user: liveConn.user,
      lastError,
      mode: globalSettings.mode,
      prefix: globalSettings.prefix,
      ownerNumberConfigured: Boolean(globalSettings.ownerNumber),
      deployedUrl: globalSettings.deployedUrl || detectedPublicOrigin || '',
      connectUrl: getPublicConnectUrl(globalSettings, getPublicBaseUrl(globalSettings)),
      publicPairingEnabled: globalSettings.publicPairingEnabled !== false,
      autoAiPrivate: Boolean(globalSettings.autoAiPrivate),
      autoVoiceReply: Boolean(globalSettings.autoVoiceReply),
      antiKickEnabled: Boolean(globalSettings.antiKickEnabled),
      autoRejoinEnabled: Boolean(globalSettings.autoRejoinEnabled),
      antiRogueAdminEnabled: Boolean(globalSettings.antiRogueAdminEnabled),
      ruleModerationEnabled: Boolean(globalSettings.ruleModerationEnabled),
      dbMode: isMongoReady() ? 'mongodb' : 'memory',
    },
    counts: {
      lockedGroups: lockedGroupsCount,
      suspendedAdmins: suspendedCount,
      pendingApologies: apologyCount,
      bannedUsers: bannedCount,
      tanzaEndpoints: TANZA_AI_ENDPOINTS.length,
    },
    pinger: {
      uptimeSeconds: pinger.uptimeSeconds,
      totalPings: pinger.totalPings,
      successCount: pinger.successCount,
      averageLatencyMs: pinger.averageLatencyMs,
      lastPingAt: pinger.lastPingAt,
      nextPingAt: pinger.nextPingAt,
      targetCount: pinger.targets.length,
    },
    tanzaAi: {
      configured: keyStatus.configured,
      source: keyStatus.source,
      baseUrl: config.tanzaAi.baseUrl,
    },
  });
});

// WhatsApp connection status (QR + Pairing) — always live, never cached
app.get('/api/whatsapp/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const liveConn = getRealConnectionState();
  res.json({
    ok: true,
    connected: liveConn.connected,
    sessionLocked: liveConn.sessionLocked,
    connectionStatus: liveConn.connectionStatus,
    verifiedAt: liveConn.verifiedAt,
    browserLabel: BROWSER_LABEL,
    sessionPersisted: isMongoReady(),
    qrAvailable: !liveConn.connected && Boolean(currentQrDataUrl),
    qrDataUrl: liveConn.connected ? null : currentQrDataUrl,
    pairingCode: !liveConn.connected && verifySession(req) ? lastPairingCode : '',
    pairingPhone: !liveConn.connected && verifySession(req) ? lastPairingPhone : '',
    user: liveConn.user,
    lastError,
  });
});

// Shared helper to generate a WhatsApp pairing code safely
const publicPairRateMap = new Map();
function checkPublicPairRateLimit(ip) {
  const key = String(ip || 'unknown');
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const maxAttempts = 15;
  const prev = (publicPairRateMap.get(key) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxAttempts) {
    return { allowed: false, retryAfterSec: Math.ceil((windowMs - (now - prev[0])) / 1000) };
  }
  prev.push(now);
  publicPairRateMap.set(key, prev);
  if (publicPairRateMap.size > 500) {
    const oldestKey = publicPairRateMap.keys().next().value;
    publicPairRateMap.delete(oldestKey);
  }
  return { allowed: true };
}

async function generatePairingCodeForPhone(rawPhone) {
  const cleanPhone = config.normalizePhone(rawPhone || '');
  if (!cleanPhone || cleanPhone.length < 9 || cleanPhone.length > 15) {
    return { status: 400, payload: { ok: false, error: 'Weka namba sahihi ya simu (mfano: 255712345678).' } };
  }
  if (isConnected) {
    return {
      status: 409,
      payload: {
        ok: false,
        error: 'Tanza-MD tayari imeunganishwa kwenye WhatsApp. Mmiliki lazima afanye Reset Session kwanza ili kuunganisha namba nyingine.',
      },
    };
  }

  try {
    const needsFreshSocket =
      !client ||
      connectionStatus === 'error' ||
      connectionStatus === 'close' ||
      Boolean(lastPairingCode) ||
      Boolean(client.authState?.creds?.pairingCode) ||
      Boolean(client.authState?.creds?.me && !client.authState?.creds?.registered);

    if (needsFreshSocket) {
      await resetUnregisteredSocket();
    }

    const ready = await waitForPairingReady(20000);
    if (!ready || !client || typeof client.requestPairingCode !== 'function') {
      return {
        status: 503,
        payload: {
          ok: false,
          error: lastError
            ? `WhatsApp socket haijawa tayari: ${lastError}`
            : 'Muunganisho wa WhatsApp unachukua muda mrefu. Subiri QR ionekane halafu jaribu Pairing Code.',
        },
      };
    }

    if (client.authState?.creds?.registered) {
      return {
        status: 409,
        payload: {
          ok: false,
          error: 'Session ya zamani bado ipo. Mmiliki afanye Reset Session kwanza kisha jaribu tena.',
        },
      };
    }

    console.log(`[WA PAIR] Requesting pairing code for ${cleanPhone.slice(0, 4)}***`);
    const code = await client.requestPairingCode(cleanPhone);
    const formatted = String(code || '').match(/.{1,4}/g)?.join('-') || String(code);
    lastPairingCode = formatted;
    lastPairingPhone = cleanPhone;
    lastError = '';
    return {
      status: 200,
      payload: {
        ok: true,
        phoneNumber: cleanPhone,
        pairingCode: formatted,
        rawCode: code,
        browserLabel: BROWSER_LABEL,
      },
    };
  } catch (err) {
    console.warn('[WA PAIR] requestPairingCode failed:', err.message);
    return {
      status: 502,
      payload: {
        ok: false,
        error: 'Imeshindwa kutengeneza pairing code. Hakikisha bot ipo kwenye host inayoishi muda mrefu (Render/Railway/VPS) kisha jaribu tena.',
        details: err.message,
      },
    };
  }
}

// Public multi-user connect portal endpoints (/connect — unlimited independent user sessions)
app.get('/api/public/status', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const liveConn = getRealConnectionState();
  const globalSettings = await getSetting('global');
  const pinger = getPingerStatus();
  const baseUrl = getPublicBaseUrl(globalSettings);
  const counts = await multiSessions.getCounts({
    connected: liveConn.connected,
    isRegistered: Boolean(liveConn.connected || liveConn.user),
  });
  const reqSessionId = String(req.query?.sessionId || '').trim();
  const mySession = reqSessionId ? await multiSessions.getPublicSessionView(reqSessionId) : null;

  res.json({
    ok: true,
    botName: config.botName,
    browserLabel: BROWSER_LABEL,
    totalConnected: counts.totalRegistered,
    activeOnline: counts.activeOnline,
    publicPairingEnabled: globalSettings.publicPairingEnabled !== false,
    connectUrl: getPublicConnectUrl(globalSettings, baseUrl),
    mySession,
    keepAlive: {
      active: pinger.active,
      totalPings: pinger.totalPings,
      uptimeSeconds: pinger.uptimeSeconds,
      lastPingAt: pinger.lastPingAt,
      nextPingAt: pinger.nextPingAt,
      primaryUrl: getActivePrimaryUrl(),
    },
  });
});

app.post('/api/public/pair', async (req, res) => {
  const globalSettings = await getSetting('global');
  if (globalSettings.publicPairingEnabled === false) {
    return res.status(403).json({
      ok: false,
      error: 'Uunganishaji wa umma umefungwa na mmiliki kwa sasa.',
    });
  }
  const clientIp = String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();
  const limit = checkPublicPairRateLimit(clientIp);
  if (!limit.allowed) {
    return res.status(429).json({
      ok: false,
      error: `Maombi mengi mno. Subiri sekunde ${limit.retryAfterSec} kisha jaribu tena.`,
    });
  }
  const result = await multiSessions.requestPairingForNewSession(req.body?.phoneNumber || '');
  return res.status(result.status).json(result.payload);
});

app.post('/api/public/qr', async (req, res) => {
  const globalSettings = await getSetting('global');
  if (globalSettings.publicPairingEnabled === false) {
    return res.status(403).json({
      ok: false,
      error: 'Uunganishaji wa umma umefungwa na mmiliki kwa sasa.',
    });
  }
  const clientIp = String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();
  const limit = checkPublicPairRateLimit(clientIp);
  if (!limit.allowed) {
    return res.status(429).json({
      ok: false,
      error: `Maombi mengi mno. Subiri sekunde ${limit.retryAfterSec} kisha jaribu tena.`,
    });
  }
  try {
    const result = await multiSessions.startOrGetQrSession(req.body?.sessionId || '');
    return res.status(result.status).json(result.payload);
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: 'Imeshindwa kuandaa QR code. Jaribu tena.',
      details: err.message,
    });
  }
});

// Owner-only connected users & payment analytics
app.get('/api/admin/users-and-payments', requireOwnerAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const liveConn = getRealConnectionState();
  const sessions = await multiSessions.listAdminSessions(liveConn);
  const payments = await getPaymentStats();
  res.json({
    ok: true,
    sessions,
    payments,
  });
});

app.delete('/api/admin/sessions/:sessionId', requireOwnerAuth, async (req, res) => {
  const sessionId = String(req.params.sessionId || '').trim();
  if (!sessionId || sessionId === 'primary') {
    return res.status(400).json({ ok: false, error: 'Session hii haiwezi kufutwa kupitia njia hii.' });
  }
  const removed = await multiSessions.disposeSession(sessionId, true);
  if (!removed) {
    return res.status(400).json({ ok: false, error: 'Session ID sio sahihi.' });
  }
  res.json({ ok: true, sessionId });
});

// Generate WhatsApp Pairing Code for owner phone number linking
app.post('/api/whatsapp/pair', requireOwnerAuth, async (req, res) => {
  const result = await generatePairingCodeForPhone(req.body?.phoneNumber || '');
  return res.status(result.status).json(result.payload);
});

app.post('/api/whatsapp/test-menu', requireOwnerAuth, async (req, res) => {
  const liveConn = getRealConnectionState();
  if (!liveConn.connected || !client?.user?.id) {
    return res.status(400).json({
      ok: false,
      error: 'WhatsApp bado haijaunganishwa live. Scan QR au weka Pairing Code kwanza.',
    });
  }
  try {
    const globalSettings = await getSetting('global');
    const prefix = String(globalSettings.prefix || config.prefix || '.').trim() || '.';
    const selfJid = `${getBareNumber(client.user.id)}@s.whatsapp.net`;
    const menuText = buildMenuText(globalSettings, prefix, client.user.name || config.botName, getPublicBaseUrl(globalSettings));
    const imageBuffer = getMenuImagePayload();
    if (imageBuffer) {
      try {
        await client.sendMessage(selfJid, { image: imageBuffer, caption: menuText });
      } catch {
        await client.sendMessage(selfJid, { text: menuText });
      }
    } else {
      await client.sendMessage(selfJid, { text: menuText });
    }
    return res.json({ ok: true, sentTo: selfJid, message: 'Menu imetumwa kwenye Message yourself (WhatsApp).' });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err.message || 'Imeshindwa kutuma test menu.' });
  }
});

app.post('/api/whatsapp/reset', requireOwnerAuth, async (req, res) => {
  try {
    if (client) {
      try { client.end(undefined); } catch {}
    }
    clearSessionDir();
    client = null;
    isConnected = false;
    currentQr = null;
    currentQrDataUrl = null;
    lastPairingCode = '';
    lastPairingPhone = '';
    lastError = '';
    startWhatsApp().catch(console.error);
    return res.json({ ok: true, message: 'Session imefutwa. QR code na pairing mpya zinatengenezwa.' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/whatsapp/logout', requireOwnerAuth, async (req, res) => {
  try {
    if (client && isConnected) {
      await client.logout();
    }
    isConnected = false;
    currentQr = null;
    currentQrDataUrl = null;
    lastPairingCode = '';
    return res.json({ ok: true, message: 'Bot imetoka kwenye WhatsApp.' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// Settings routes (never return raw API keys)
app.get('/api/settings', requireOwnerAuth, async (req, res) => {
  const settings = await getSetting('global');
  const keyStatus = getTanzaApiKeyStatus();
  res.json({
    ok: true,
    settings: {
      mode: settings.mode,
      prefix: settings.prefix,
      ownerNumber: settings.ownerNumber || '',
      deployedUrl: settings.deployedUrl || '',
      connectUrl: getPublicConnectUrl(settings, getPublicBaseUrl(settings)),
      pingIntervalMs: settings.pingIntervalMs,
      publicPairingEnabled: settings.publicPairingEnabled !== false,
      react: Boolean(settings.react),
      statusview: Boolean(settings.statusview),
      statusreact: settings.statusreact !== false,
      statusreactemoji: String(settings.statusreactemoji || 'auto').slice(0, 12),
      statuscomment: Boolean(settings.statuscomment),
      statusreply: settings.statusreply || '',
      antiBanEnabled: settings.antiBanEnabled !== false,
      antiBanMode: ['off', 'normal', 'strict'].includes(settings.antiBanMode) ? settings.antiBanMode : 'normal',
      autoTyping: settings.autoTyping !== false,
      autoAiPrivate: Boolean(settings.autoAiPrivate),
      autoVoiceReply: Boolean(settings.autoVoiceReply),
      autoAiGroup: Boolean(settings.autoAiGroup),
      antiKickEnabled: Boolean(settings.antiKickEnabled),
      autoRejoinEnabled: Boolean(settings.autoRejoinEnabled),
      antiRogueAdminEnabled: Boolean(settings.antiRogueAdminEnabled),
      ruleModerationEnabled: Boolean(settings.ruleModerationEnabled),
      blockLinks: Boolean(settings.blockLinks),
      warningLimit: Number(settings.warningLimit) || 2,
      bannedWords: Array.isArray(settings.bannedWords) ? settings.bannedWords : [],
      allowOwnerBypassProtection: Boolean(settings.allowOwnerBypassProtection),
      officialGroupInvite: config.officialGroupInvite,
      officialGroupJid: settings.officialGroupJid || '',
      autoJoinOfficialGroup: settings.autoJoinOfficialGroup !== false,
      autoReactOfficialGroup: settings.autoReactOfficialGroup !== false,
      officialChannelUrl: config.officialChannelUrl,
      officialChannelJid: settings.officialChannelJid || '',
      autoFollowOfficialChannel: settings.autoFollowOfficialChannel !== false,
      autoReactOfficialChannel: settings.autoReactOfficialChannel !== false,
      welcomeEnabled: settings.welcomeEnabled !== false,
      welcomeText: settings.welcomeText || '',
      bannedGroups: Array.isArray(settings.bannedGroups) ? settings.bannedGroups : [],
    },
    tanzaAi: keyStatus,
  });
});

app.patch('/api/settings', requireOwnerAuth, async (req, res) => {
  const body = req.body || {};
  const updates = {};

  if (body.mode === 'public' || body.mode === 'private') updates.mode = body.mode;
  if (typeof body.prefix === 'string' && body.prefix.trim()) {
    updates.prefix = sanitizeText(body.prefix, 3);
  }
  if (typeof body.ownerNumber === 'string') {
    updates.ownerNumber = config.normalizePhone(body.ownerNumber);
  }
  if (typeof body.deployedUrl === 'string') {
    const raw = body.deployedUrl.trim();
    if (!raw) {
      updates.deployedUrl = '';
    } else {
      const check = validateExternalUrl(raw);
      if (!check.valid) {
        return res.status(400).json({ ok: false, error: `Deploy URL sio sahihi: ${check.error}` });
      }
      updates.deployedUrl = check.url;
      detectedPublicOrigin = config.normalizeOrigin(check.url) || detectedPublicOrigin;
      ensurePrimaryTarget(check.url);
    }
  }
  if (typeof body.pingIntervalMs === 'number' && Number.isFinite(body.pingIntervalMs)) {
    const safeMs = await reschedulePinger(body.pingIntervalMs);
    updates.pingIntervalMs = safeMs;
  }

  for (const flag of [
    'publicPairingEnabled',
    'autoJoinOfficialGroup',
    'autoReactOfficialGroup',
    'autoFollowOfficialChannel',
    'autoReactOfficialChannel',
    'welcomeEnabled',
    'react',
    'statusview',
    'statusreact',
    'statuscomment',
    'antiBanEnabled',
    'autoTyping',
    'autoAiPrivate',
    'autoVoiceReply',
    'autoAiGroup',
    'antiKickEnabled',
    'autoRejoinEnabled',
    'antiRogueAdminEnabled',
    'ruleModerationEnabled',
    'blockLinks',
    'allowOwnerBypassProtection',
  ]) {
    if (typeof body[flag] === 'boolean') updates[flag] = body[flag];
  }
  if (typeof body.statusreactemoji === 'string' && body.statusreactemoji.trim()) {
    updates.statusreactemoji = sanitizeText(body.statusreactemoji, 12);
  }
  if (['off', 'normal', 'strict'].includes(body.antiBanMode)) {
    updates.antiBanMode = body.antiBanMode;
  }

  // Official group invite URL & channel URL are permanently locked in code
  updates.officialGroupInvite = config.officialGroupInvite;
  updates.officialChannelUrl = config.officialChannelUrl;
  if (typeof body.officialGroupJid === 'string') {
    const rawJid = body.officialGroupJid.trim();
    if (!rawJid) {
      updates.officialGroupJid = '';
    } else if (rawJid.endsWith('@g.us')) {
      updates.officialGroupJid = rawJid;
    } else {
      return res.status(400).json({ ok: false, error: 'Group JID lazima iishie na @g.us.' });
    }
  }
  if (typeof body.officialChannelJid === 'string') {
    const rawChJid = body.officialChannelJid.trim();
    if (!rawChJid) {
      updates.officialChannelJid = '';
    } else if (rawChJid.endsWith('@newsletter')) {
      updates.officialChannelJid = rawChJid;
    } else {
      return res.status(400).json({ ok: false, error: 'Channel JID lazima iishie na @newsletter.' });
    }
  }
  if (typeof body.welcomeText === 'string') {
    updates.welcomeText = sanitizeText(body.welcomeText, 300);
  }
  if (typeof body.statusreply === 'string') {
    updates.statusreply = sanitizeText(body.statusreply, 200);
  }
  if (typeof body.warningLimit === 'number' && Number.isFinite(body.warningLimit)) {
    updates.warningLimit = Math.max(1, Math.min(10, Math.round(body.warningLimit)));
  }
  if (Array.isArray(body.bannedWords)) {
    updates.bannedWords = body.bannedWords
      .map((w) => sanitizeText(String(w || ''), 40).toLowerCase())
      .filter(Boolean)
      .slice(0, 100);
  }

  const saved = await updateSetting('global', updates);
  res.json({
    ok: true,
    settings: saved,
    tanzaAi: getTanzaApiKeyStatus(),
  });
});

// Admin endpoint: Auto-detect official WhatsApp channel JID and trigger follow + group join on all active bots
app.post('/api/admin/channel/sync', requireOwnerAuth, async (req, res) => {
  const settings = await getSetting('global');
  const rawChJid = typeof req.body?.channelJid === 'string' ? req.body.channelJid.trim() : '';
  if (rawChJid && !rawChJid.endsWith('@newsletter')) {
    return res.status(400).json({ ok: false, error: 'Channel JID lazima iishie na @newsletter.' });
  }
  if (rawChJid) {
    await updateSetting('global', { officialChannelJid: rawChJid, officialChannelUrl: config.officialChannelUrl });
  }

  const activeSockets = [];
  if (isConnected && client) {
    activeSockets.push({ sessionId: 'primary', sock: client });
  }
  if (typeof multiSessions.getActiveSockets === 'function') {
    for (const s of multiSessions.getActiveSockets()) {
      activeSockets.push({ sessionId: s.sessionId, sock: s.sock });
    }
  }

  if (activeSockets.length === 0) {
    return res.json({
      ok: false,
      error: 'Hakuna bot iliyounganishwa sasa hivi. Unganisha WhatsApp kwanza ili kutambua na kufollow channel.',
      officialChannelJid: rawChJid || settings.officialChannelJid || '',
      results: [],
    });
  }

  const results = await syncAllOfficialTargets(activeSockets, {
    channelUrl: config.officialChannelUrl,
    channelJid: rawChJid || settings.officialChannelJid || '',
  });
  const updatedSettings = await getSetting('global');
  const followedCount = results.filter((r) => r.channel?.ok).length;
  const groupJoinedCount = results.filter((r) => r.group?.ok).length;

  return res.json({
    ok: followedCount > 0 || groupJoinedCount > 0,
    officialChannelUrl: config.officialChannelUrl,
    officialChannelJid: updatedSettings.officialChannelJid || '',
    officialGroupJid: updatedSettings.officialGroupJid || '',
    totalBots: activeSockets.length,
    followedCount,
    groupJoinedCount,
    results,
  });
});

// Protection & Apology queue routes
app.get('/api/protection', requireOwnerAuth, (req, res) => {
  res.json({
    ok: true,
    groups: listGroupGuards(),
    bannedUsers: listBannedUsers(),
  });
});

app.post('/api/protection/approve', requireOwnerAuth, async (req, res) => {
  const groupJid = sanitizeText(req.body?.groupJid || '', 120);
  const phone = config.normalizePhone(req.body?.phone || '');
  if (!phone) return res.status(400).json({ ok: false, error: 'Namba inahitajika.' });
  const result = await approveAndRestoreAdmin(client, groupJid, phone);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

app.post('/api/protection/ban', requireOwnerAuth, async (req, res) => {
  const phone = config.normalizePhone(req.body?.phone || '');
  const reason = sanitizeText(req.body?.reason || 'Kuvunja sheria za group', 200);
  if (!phone || phone.length < 9) {
    return res.status(400).json({ ok: false, error: 'Weka namba sahihi ya simu.' });
  }
  const jid = toJid(phone);
  await updateUser(jid, { banned: true, banReason: reason, bannedAt: new Date() });
  res.json({ ok: true, phone, reason });
});

app.post('/api/protection/unban', requireOwnerAuth, async (req, res) => {
  const phone = config.normalizePhone(req.body?.phone || '');
  if (!phone) return res.status(400).json({ ok: false, error: 'Namba inahitajika.' });
  await updateUser(toJid(phone), {
    banned: false,
    warnings: 0,
    banReason: '',
    bannedAt: null,
    apologyPending: false,
  });
  res.json({ ok: true, phone });
});

app.post('/api/protection/lockdown/lift', requireOwnerAuth, (req, res) => {
  const groupJid = sanitizeText(req.body?.groupJid || '', 120);
  if (!groupJid) return res.status(400).json({ ok: false, error: 'Group ID inahitajika.' });
  liftGroupLockdown(client, groupJid);
  res.json({ ok: true, groupJid });
});

// Keep-alive pinger routes
app.get('/api/pinger', requireOwnerAuth, (req, res) => {
  res.json({ ok: true, ...getPingerStatus() });
});

app.post('/api/pinger/targets', requireOwnerAuth, (req, res) => {
  const label = sanitizeText(req.body?.label || 'Deployed Bot URL', 60);
  const check = validateExternalUrl(req.body?.url || '');
  if (!check.valid) {
    return res.status(400).json({ ok: false, error: check.error });
  }
  const target = addPingTarget({
    id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label,
    url: check.url,
    enabled: true,
    lastStatus: null,
    lastLatencyMs: null,
    lastOk: null,
    lastCheckedAt: null,
  });
  res.json({ ok: true, target });
});

app.delete('/api/pinger/targets/:id', requireOwnerAuth, (req, res) => {
  const removed = removePingTarget(String(req.params.id || ''));
  if (!removed) return res.status(404).json({ ok: false, error: 'Target haikupatikana.' });
  res.json({ ok: true });
});

app.post('/api/pinger/run', requireOwnerAuth, async (req, res) => {
  const results = await runKeepAliveCycle();
  res.json({ ok: true, results, status: getPingerStatus() });
});

// Tanza-AI Official Endpoints Catalog & Server Proxy Tester
app.get('/api/tanza-ai/endpoints', requireOwnerAuth, (req, res) => {
  res.json({
    ok: true,
    baseUrl: config.tanzaAi.baseUrl,
    keyStatus: getTanzaApiKeyStatus(),
    endpoints: TANZA_AI_ENDPOINTS,
    recentLogs: getAiHistory(),
  });
});

app.post('/api/tanza-ai/test', requireOwnerAuth, async (req, res) => {
  const endpointId = String(req.body?.endpointId || '');
  const endpoint = TANZA_AI_ENDPOINTS.find((e) => e.id === endpointId);
  if (!endpoint) {
    return res.status(400).json({ ok: false, error: 'Endpoint ya Tanza-AI haijulikani.' });
  }
  const payload = endpoint.method === 'POST' ? req.body?.payload || {} : null;
  const result = await callTanzaEndpoint(endpoint.method, endpoint.path, payload);
  return res.status(result.ok ? 200 : result.status || 502).json(result);
});

// Abliner Mobile Money webhook (HMAC-SHA256 verified against exact raw body)
app.post('/api/abliner/webhook', async (req, res) => {
  const sig = req.headers['x-webhook-signature'] || req.headers['x-abliner-signature'] || '';
  const ts = req.headers['x-webhook-timestamp'] || req.headers['x-abliner-timestamp'] || '';
  const rawBody = req.rawBody || '';

  const check = verifyWebhookSignature(rawBody, sig, ts);
  if (!check.ok) {
    return res.status(401).json({ ok: false, error: check.error });
  }

  let event = {};
  try {
    event = JSON.parse(rawBody || '{}');
  } catch {
    return res.status(400).json({ ok: false, error: 'Invalid JSON payload.' });
  }

  const data = event?.data || event;
  const ref = String(data?.reference || data?.id || event?.id || '').trim();
  const status = String(data?.status || event?.status || '').toLowerCase();

  if (!ref) {
    return res.status(200).json({ ok: true, ignored: true });
  }

  if (['completed', 'paid', 'success', 'succeeded'].includes(status)) {
    const credited = await markOrderCompletedAndCredit(ref);
    if (credited.ok && !credited.alreadyCredited && client) {
      const order = credited.order;
      const target = order.replyJid || order.userJid;
      const congrats =
        `🎉 *Hongera!* Malipo yako ya *${order.currency} ${order.amount}* yamekamilika!\n` +
        `Umenunua *${order.coins} coins*.\n` +
        `Salio jipya: *${credited.newBalance} coins*\n` +
        `Sasa unaweza kuendelea kutumia bot yako!`;
      client.sendMessage(target, { text: congrats }).catch(() => {});
    }
  } else if (['failed', 'cancelled', 'canceled', 'expired', 'rejected'].includes(status)) {
    await markOrderFailed(ref, `Webhook status: ${status}`);
  }

  return res.status(200).json({ ok: true });
});

// Abliner payment status overview (owner-only, never exposes secret keys)
app.get('/api/payments/status', requireOwnerAuth, (req, res) => {
  res.json({
    ok: true,
    abliner: getAblinerConfigStatus(),
    packages: COIN_PACKAGES,
  });
});

// Public image route for .tourl / .imgurl uploads (strict filename validation + DB fallback)
const UPLOADED_IMAGES_DIR = path.resolve(PUBLIC_DIR, 'image');
app.get('/image/:filename', async (req, res) => {
  try {
    const safeName = path.basename(String(req.params.filename || '').trim());
    if (!/^[a-z0-9_-]+\.(png|jpg|jpeg|webp)$/i.test(safeName)) {
      return res.status(400).json({ ok: false, error: 'Jina la picha sio sahihi.' });
    }
    const ext = path.extname(safeName).toLowerCase();
    const allowedMime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
        ? 'image/webp'
        : 'image/png';

    const diskPath = path.resolve(UPLOADED_IMAGES_DIR, safeName);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (diskPath.startsWith(UPLOADED_IMAGES_DIR + path.sep) && fs.existsSync(diskPath)) {
      res.setHeader('Content-Type', allowedMime);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.sendFile(diskPath);
    }

    const stored = await getUploadedImage(safeName);
    if (!stored || !stored.dataBase64) {
      return res.status(404).json({ ok: false, error: 'Picha haijapatikana.' });
    }
    const buf = Buffer.from(stored.dataBase64, 'base64');
    res.setHeader('Content-Type', allowedMime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(buf);
  } catch {
    return res.status(500).json({ ok: false, error: 'Imeshindwa kufungua picha.' });
  }
});

// Owner-only list of uploaded .tourl images
app.get('/api/images', requireOwnerAuth, async (req, res) => {
  const settings = await getSetting('global');
  const base = getPublicBaseUrl(settings).replace(/\/+$/, '');
  const rows = await listUploadedImages(50);
  res.json({
    ok: true,
    images: rows.map((row) => ({
      filename: row.filename,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt,
      url: base ? `${base}/image/${row.filename}` : `/image/${row.filename}`,
    })),
  });
});

// Owner-only list of uploaded .zipurl files
app.get('/api/zips', requireOwnerAuth, async (req, res) => {
  const settings = await getSetting('global');
  const base = getPublicBaseUrl(settings).replace(/\/+$/, '');
  const rows = await listUploadedZips(50);
  res.json({
    ok: true,
    zips: rows.map((row) => ({
      filename: row.filename,
      originalName: row.originalName,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt,
      url: base ? `${base}/zip/download/${row.filename}` : `/zip/download/${row.filename}`,
    })),
  });
});

// Dedicated public user connect page (link shown under .menu)
app.get('/connect', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'connect.html'));
});

// Legacy route redirect
app.get('/qr', (req, res) => {
  res.redirect('/connect');
});

app.get('/status', (req, res) => {
  res.redirect('/api/health');
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Global error handler so unexpected errors return JSON instead of crashing serverless functions
app.use((err, req, res, _next) => {
  console.error('Unhandled Express error:', err?.message || err);
  if (res.headersSent) return;
  res.status(500).json({ ok: false, error: 'Hitilafu ya ndani ya server imetokea.' });
});

const PORT = Number(process.env.PORT) || 3000;

let bootstrapped = false;
async function bootstrapServices() {
  if (bootstrapped) return;
  bootstrapped = true;
  await connectDB();
  if (!IS_VERCEL_SERVERLESS) {
    await startPinger(detectedPublicOrigin);
    ensureWaWatchdog();
    startWhatsApp().catch((err) => console.error('WhatsApp init error:', err.message));
    multiSessions.restoreAllRegistered().catch((err) => console.error('Multi-session restore error:', err.message));
  }
}

if (require.main === module) {
  bootstrapServices()
    .then(() => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`🌐 Tanza-MD Control Server listening on http://0.0.0.0:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Fatal bootstrap error:', err);
      process.exit(1);
    });
} else {
  // Serverless import (e.g., Vercel) — never crash module load
  bootstrapServices().catch((err) => console.error('Serverless bootstrap error:', err.message));
}

module.exports = app;
