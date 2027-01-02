const fs = require('fs');
const os = require('os');
const path = require('path');
const yts = require('yt-search');
const ytdl = require('@distube/ytdl-core');
const { Tiktok } = require('@tobyg74/tiktok-api-dl');

const config = require('./config');
const whatsapp = require('./lib/whatsapp');
const {
  getSetting,
  updateSetting,
  getUser,
  updateUser,
  listBannedUsers,
  listGroupGuards,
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
  getUserCoins,
  deductUserCoin,
  createPaymentOrder,
  getPaymentOrder,
  markOrderCompletedAndCredit,
  markOrderFailed,
  saveUploadedImage,
  saveUploadedZip,
  getBotPrefix,
  setBotPrefix,
  clearBotPrefix,
} = require('./database/db');
const {
  COIN_PACKAGES,
  getAblinerConfigStatus,
  resolveCoinPackage,
  normalizeMobileMoneyPhone,
  buildCoinPromptText,
  createMobileMoneyDeposit,
  checkTransactionStatus,
} = require('./lib/abliner');
const {
  searchDjMwangaFirstAudio,
  resolveAndDownloadMp3,
  resolveAndDownloadMp4,
  resolveTikTokVideo,
  resolveFacebookVideo,
  resolveInstagramVideo,
  resolveTwitterVideo,
  resolveSocialVideo,
  extractTiktokVideoUrl,
} = require('./lib/downloaders');
const {
  paceOutgoingMessage,
  getAntiBanStatus,
  resetAntiBanCounters,
} = require('./lib/antiban');
const { getFootballScores } = require('./lib/football');
const { getWeatherReport, getNewsReport } = require('./lib/info');
const {
  getBareNumber,
  toJid,
  getBotJid,
  isOwner,
  isGroupAdmin,
  approveAndRestoreAdmin,
  liftGroupLockdown,
} = require('./lib/protection');
const {
  runWithTanzaApiKey,
  askTextAI,
  askPowerfulAI,
  textToVoice,
  generateVectorImage,
  generateVideo,
  transcribeAudio,
  generateCode,
  translateText,
  runShieldScan,
  getShieldTerminal,
} = require('./lib/tanza-ai');

function getMenuImagePayload() {
  try {
    if (fs.existsSync(config.menuImageFile)) {
      return fs.readFileSync(config.menuImageFile);
    }
  } catch (err) {
    console.warn('Could not load local menu image:', err.message);
  }
  return null;
}

function formatUptimeShort(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function formatNowEat() {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Dar_es_Salaam',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date());
  } catch {
    return new Date().toLocaleString();
  }
}

function getPublicConnectUrl(globalSettings = {}, fallbackBaseUrl = '') {
  const candidates = [
    globalSettings.deployedUrl,
    globalSettings.runtimePublicUrl,
    fallbackBaseUrl,
    config.deployedUrl,
  ];
  for (const raw of candidates) {
    const clean = String(raw || '').trim().replace(/\/+$/, '');
    if (!clean) continue;
    try {
      const parsed = new URL(/^https?:\/\//i.test(clean) ? clean : `https://${clean}`);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return `${parsed.origin}/connect`;
      }
    } catch {
      // skip invalid URL
    }
  }
  return '';
}

function extractInviteCode(rawLink) {
  const clean = String(rawLink || '').trim();
  if (!clean) return '';
  const match = clean.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{10,40})/i);
  if (match) return match[1];
  if (/^[A-Za-z0-9_-]{16,40}$/.test(clean)) return clean;
  return '';
}

function normalizeOfficialGroupUrl(rawLink) {
  const code = extractInviteCode(rawLink);
  return code ? `https://chat.whatsapp.com/${code}` : '';
}

function getMonthGreeting() {
  return 'Welcome Tanzania.';
}

const MENU_CATEGORIES = [
  {
    key: 'general',
    icon: '🌐',
    label: 'GENERAL',
    commands: ['botstatus', 'coins', 'deploy', 'getcoin', 'habari', 'halihewa', 'help', 'livescore', 'menu', 'mpira', 'news', 'ping', 'private', 'public', 'qrcode', 'repo', 'tourl', 'translate', 'walink', 'weather', 'zipurl'],
  },
  {
    key: 'ai',
    icon: '🤖',
    label: 'AI & CHAT',
    commands: ['ai', 'aigroup', 'aipm', 'apikey', 'code', 'image', 'pair', 'paired', 'powerful', 'shield', 'shieldlog', 'soma', 'stt', 'tanza', 'totext', 'transcribe', 'unpair', 'video', 'voice', 'voicereply', 'vtt'],
  },
  {
    key: 'media',
    icon: '📥',
    label: 'DOWNLOADERS & MEDIA',
    commands: ['audio', 'fb', 'fbdl', 'ig', 'igdl', 'mp3', 'mp4', 'play', 'social', 'song', 'tiktok', 'tt', 'twitter', 'x', 'yt', 'ytmp3', 'ytmp4'],
  },
  {
    key: 'group',
    icon: '👥',
    label: 'GROUP',
    commands: ['add', 'addgroup', 'allowedgroups', 'allowgroup', 'close', 'delgroup', 'demote', 'groupdesc', 'groupinfo', 'groupjid', 'groupname', 'kick', 'link', 'open', 'promote', 'resetlink', 'tagall', 'welcome'],
  },
  {
    key: 'protection',
    icon: '🛡️',
    label: 'PROTECTION',
    commands: ['antiban', 'antiguard', 'apologies', 'approve', 'autorejoin', 'ban', 'bangroup', 'banned', 'bannedgroups', 'lockdown', 'unban', 'unbangroup'],
  },
  {
    key: 'settings',
    icon: '⚙️',
    label: 'SETTINGS',
    commands: ['autochannelreact', 'autojoin', 'autotyping', 'join', 'prefix', 'react', 'setowner', 'setprefix', 'setreactchannel', 'setstatusreply', 'statuscomment', 'statusreact', 'statusview'],
  },
];

function getTotalMenuCommands() {
  return MENU_CATEGORIES.reduce((sum, cat) => sum + cat.commands.length, 0);
}

function buildMenuText(globalSettings, prefix = '.', pushName = '', runtimeBaseUrl = '', categoryFilter = '') {
  const modeLabel = globalSettings.mode === 'public' ? 'PUBLIC' : 'PRIVATE';
  const connectUrl = getPublicConnectUrl(globalSettings, runtimeBaseUrl);
  const displayName = String(pushName || config.botName || 'Owner').trim().slice(0, 32);
  const totalCmds = getTotalMenuCommands();
  const normalizedFilter = String(categoryFilter || '').trim().toLowerCase();

  let selectedCategories = MENU_CATEGORIES;
  if (normalizedFilter) {
    const matched = MENU_CATEGORIES.filter(
      (c) => c.key === normalizedFilter || c.label.toLowerCase().includes(normalizedFilter)
    );
    if (matched.length > 0) {
      selectedCategories = matched;
    }
  }

  const lines = [
    `╭───────────────────────────╮`,
    `│  ⚡ *TANZA-MD V2*`,
    `│  _Small Name. Smart Power._`,
    `├───────────────────────────┤`,
    `🌅 Hey — *${displayName}*`,
    `🎉 ${getMonthGreeting()}`,
    `🕒 ${formatNowEat()}   ⏱ ${formatUptimeShort(process.uptime())}`,
    `📦 ${totalCmds} cmds  ·  🔤 ${prefix}  ·  ${modeLabel}`,
    `├───────────────────────────┤`,
  ];

  for (const cat of selectedCategories) {
    lines.push('');
    lines.push(`╭─ ${cat.icon} 『 *${cat.label}  ·  ${cat.commands.length}* 』`);
    for (const cmd of cat.commands) {
      lines.push(`┆ ${prefix}${cmd}`);
    }
    lines.push(`╰─────────────────`);
  }

  lines.push('');
  lines.push(`├───────────────────────────┤`);
  lines.push(`💡 ${prefix}menu <category>  ·  💡 ${prefix}ping`);
  if (connectUrl) {
    lines.push(`🔗 Connect: ${connectUrl}`);
  }
  lines.push(`🟢 Auto-Ping 24/7: *ACTIVE*`);
  lines.push(`⚡ powered by Tanza-MD`);
  lines.push(`╰───────────────────────────╯`);

  return lines.join('\n');
}

function buildOfficialReactCard(globalSettings, prefix = '.') {
  const isActive = globalSettings.autoReactOfficialGroup !== false;
  const targetJid = String(globalSettings.officialGroupJid || '').trim();
  const inviteUrl = config.officialGroupInvite;
  const nowStr = formatNowEat();

  return [
    `┌─ 『 *TANZA-MD* 』`,
    `│ 📅 ${nowStr}`,
    `├───────────────────────────`,
    `│ ❖ *OFFICIAL GROUP REACTION*`,
    `│ ${isActive ? '✅ Automatic (ON)' : '⏸️ Paused (OFF)'}`,
    `│`,
    `│ Kila post kwenye *group letu rasmi pekee*`,
    `│ inapata reaction ya emoji moja kwa moja`,
    `│ bila kuweka reaction kwenye groups nyingine.`,
    `│`,
    `│ Target Group: ${targetJid ? `\`${targetJid}\`` : '_Bado halijawekwa_'}`,
    inviteUrl ? `│ Invite: ${inviteUrl}` : `│ Tumia: *${prefix}setofficialgroup <link>*`,
    `│ Badili: *${prefix}autochannelreact on|off*`,
    `└─ _TANZA-MD V2_`,
  ].join('\n');
}

function buildWelcomeMessage(userNum, groupName, globalSettings = {}) {
  const inviteUrl = config.officialGroupInvite;
  const customGreeting = String(globalSettings.welcomeText || '').trim();
  const safeGroup = String(groupName || 'Official Community').trim();

  const lines = [
    `╭───────────────────────────╮`,
    `│  ✨ *KARIBU SANA*`,
    `╰───────────────────────────╯`,
    ``,
    `Habari @${userNum},`,
    customGreeting || `Karibu sana kwenye *${safeGroup}*! Tunafurahi kuwa nawe katika familia yetu.`,
    ``,
    `📌 *Miongozo Mfupi:*`,
    `┆ Heshimu kila mwanachama`,
    `┆ Epuka spam na link zisizo na ruhusa`,
    `┆ Shiriki kwa adabu na upendo`,
  ];

  if (inviteUrl) {
    lines.push(``);
    lines.push(`╭─ 🔗 『 *JIUNGE NA GROUP LETU* 』`);
    lines.push(`┆ ${inviteUrl}`);
    lines.push(`╰─────────────────`);
  }

  lines.push(``);
  lines.push(`_— ${config.botName} Community_`);
  return lines.join('\n');
}

const TANZANIA_IMAGE_SLUGS = ['kilimanjaro', 'mbeya', 'mwanza', 'arusha', 'dodoma', 'zanzibar', 'serengeti', 'tanganyika'];

function makeTanzaniaImageFilename(ext = 'png') {
  const slug = TANZANIA_IMAGE_SLUGS[Math.floor(Math.random() * TANZANIA_IMAGE_SLUGS.length)];
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${slug}-${token}.${ext}`;
}

function makeSafeZipFilename(originalName = '') {
  const base = path
    .basename(String(originalName || 'file.zip'), path.extname(String(originalName || 'file.zip')))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const slug = base || TANZANIA_IMAGE_SLUGS[Math.floor(Math.random() * TANZANIA_IMAGE_SLUGS.length)];
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  return `${slug}-${token}.zip`;
}

function isValidZipBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  // Standard ZIP signatures: PK\x03\x04 (local), PK\x05\x06 (empty), PK\x07\x08 (spanned)
  return (
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[2] === 0x05 && buf[3] === 0x06) ||
      (buf[2] === 0x07 && buf[3] === 0x08))
  );
}

async function handleCommand(sock, m, body, prefix = '.', runtimeBaseUrl = '', extras = {}) {
  const downloadMediaBuffer = typeof extras.downloadMediaBuffer === 'function' ? extras.downloadMediaBuffer : null;
  const sessionId = String(extras.sessionId || 'primary').trim() || 'primary';
  const from = m.key.remoteJid;
  const isGroup = from.endsWith('@g.us');
  const sender = m.key.fromMe ? getBotJid(sock) : (m.key.participant || from);
  const args = body.trim().split(/\s+/).slice(1);
  const command = body.slice(prefix.length).trim().split(/\s+/).shift().toLowerCase();

  const globalSettings = await getSetting('global');
  const participantAlt = m.key?.participantAlt || '';
  const senderIsOwner =
    Boolean(m.key.fromMe) ||
    isOwner(sender, sock, globalSettings) ||
    (participantAlt ? isOwner(participantAlt, sock, globalSettings) : false);
  // Strict per-bot owner check for changing THIS bot's own prefix (never lets another user or global config.ownerNumber overwrite it)
  const isSelfBotJid = (jid) => {
    const sNum = getBareNumber(jid);
    if (!sNum) return false;
    const bNum = getBareNumber(sock?.user?.id || '');
    const bLid = getBareNumber(sock?.user?.lid || '');
    return Boolean((bNum && sNum === bNum) || (bLid && sNum === bLid));
  };
  const senderIsThisBotOwner =
    sessionId === 'primary'
      ? senderIsOwner
      : Boolean(m.key.fromMe) || isSelfBotJid(sender) || (participantAlt ? isSelfBotJid(participantAlt) : false);
  const groupIsAllowed = isGroup ? await isGroupAllowed(from) : false;
  const senderIsPaired = senderIsOwner || groupIsAllowed || (await isPairedAiUser(sender));
  const effectiveApiKey = await getEffectiveTanzaApiKey(sender, sock?.user?.id || '');
  const hasPersonalKey = Boolean(effectiveApiKey);

  const targetFallbackJid = m.key.fromMe && from.endsWith('@lid') ? getBotJid(sock) : '';

  const autoTypingOn = globalSettings.autoTyping !== false;
  const triggerTyping = async (state = 'composing') => {
    if (!autoTypingOn || !from || from === 'status@broadcast') return;
    if (typeof sock?.sendPresenceUpdate !== 'function') return;
    try {
      await sock.sendPresenceUpdate(state, from);
    } catch {}
  };

  // Emit real WhatsApp "typing..." indicator immediately when a command starts
  if (autoTypingOn) {
    triggerTyping('composing').catch(() => {});
  }

  const reply = async (text) => {
    const pacing = await paceOutgoingMessage(sock, globalSettings, from, text, {
      isOwnerSelf: Boolean(m.key.fromMe),
      skipRepeatCheck: command === 'menu' || command === 'ping',
      skipPresence: !autoTypingOn,
    });
    if (!pacing.allowed) return;
    if (autoTypingOn && command !== 'ping') {
      await triggerTyping('composing');
      await new Promise((r) => setTimeout(r, 700));
    }
    try {
      await sock.sendMessage(from, { text }, { quoted: m });
    } catch (err) {
      console.warn('Quoted reply failed, retrying without quote:', err.message);
      try {
        await sock.sendMessage(from, { text });
      } catch (err2) {
        if (targetFallbackJid) {
          console.warn('Direct reply to @lid failed, retrying bot self JID:', err2.message);
          await sock.sendMessage(targetFallbackJid, { text });
        } else {
          throw err2;
        }
      }
    } finally {
      if (autoTypingOn) {
        triggerTyping('paused').catch(() => {});
      }
    }
  };

  // Commands allowed for paired AI users even when bot is in Private Mode
  const pairedAllowedCommands = ['menu', 'help', 'ping', 'repo', 'deploy', 'botlink', 'coins', 'balance', 'mycoins', 'getcoin', 'buycoin', 'topup', 'ai', 'tanza', 'powerful', 'voice', 'transcribe', 'vtt', 'stt', 'totext', 'soma', 'translate', 'code', 'image', 'weather', 'halihewa', 'hewa', 'clima', 'forecast', 'news', 'habari', 'mpira', 'livescore', 'audio', 'play', 'song', 'mp3'];
  const coinAlwaysAllowed = ['menu', 'help', 'ping', 'repo', 'deploy', 'botlink', 'coins', 'balance', 'mycoins', 'getcoin', 'buycoin', 'topup', 'weather', 'halihewa', 'hewa', 'clima', 'forecast', 'news', 'habari'];

  // Enforce Public / Private Mode (.menu, .help, .coins, .getcoin always work; paired users can use Tanza-AI commands)
  if (globalSettings.mode === 'private' && !senderIsOwner) {
    const canUsePaired = senderIsPaired && pairedAllowedCommands.includes(command);
    if (!canUsePaired && !coinAlwaysAllowed.includes(command)) {
      if (!isGroup) {
        await reply('Tanza-MD ipo kwenye *PRIVATE MODE*. Mmiliki wa bot pekee ndiye anayeweza kutumia amri sasa hivi.');
      }
      return;
    }
  }

  // Enforce internal banned group lock (non-owners cannot run bot commands inside banned groups)
  if (isGroup && !senderIsOwner && (await isGroupBanned(from))) {
    return;
  }

  // Enforce banned user restriction
  const userRecord = await getUser(sender);
  if (userRecord.banned && !senderIsOwner) {
    await reply(
      `Akaunti yako imefungiwa kutumia Tanza-MD.\nSababu: ${userRecord.banReason || 'Kuvunja sheria za group'}.\nTuma *samahani* kuomba msamaha.`
    );
    return;
  }

  const requireAiCoin = async (cost = 1) => {
    if (senderIsOwner || hasPersonalKey) return true;
    const needed = Math.max(1, Math.floor(Number(cost) || 1));
    const balance = await getUserCoins(sender);
    if (balance < needed) {
      await reply(buildCoinPromptText(prefix, balance));
      return false;
    }
    return true;
  };

  const spendAiCoin = async (cost = 1) => {
    if (senderIsOwner || hasPersonalKey) return null;
    const result = await deductUserCoin(sender, cost);
    return result.remaining;
  };

  const requireOwner = async () => {
    if (!senderIsOwner) {
      await reply('Amri hii ni ya *Mmiliki wa Bot (Owner)* pekee.');
      return false;
    }
    return true;
  };

  const requireGroupAdminAndBotAdmin = async () => {
    if (!isGroup) {
      await reply('Amri hii inafanya kazi kwenye vikundi (groups) tu.');
      return false;
    }
    if (!senderIsOwner && !(await isGroupAdmin(sock, from, sender))) {
      await reply('Wewe si admin wa group hili.');
      return false;
    }
    if (!(await isGroupAdmin(sock, from, getBotJid(sock)))) {
      await reply('Tanza-MD lazima awe admin kwanza.');
      return false;
    }
    return true;
  };

  return runWithTanzaApiKey(effectiveApiKey, async () => {
  switch (command) {
    case 'menu':
    case 'help': {
      const pushName = m.pushName || sock.user?.name || config.botName;
      const categoryFilter = args[0] || '';
      const menuText = buildMenuText(globalSettings, prefix, pushName, runtimeBaseUrl, categoryFilter);
      const imageBuffer = getMenuImagePayload();
      const sendTargets = targetFallbackJid ? [from, targetFallbackJid] : [from];
      let sentOk = false;

      if (imageBuffer) {
        for (const targetJid of sendTargets) {
          if (sentOk) break;
          try {
            await sock.sendMessage(
              targetJid,
              { image: imageBuffer, caption: menuText },
              { quoted: m }
            );
            sentOk = true;
          } catch (err) {
            console.warn('Menu image with quote failed, retrying without quote:', err.message);
            try {
              await sock.sendMessage(targetJid, { image: imageBuffer, caption: menuText });
              sentOk = true;
            } catch (err2) {
              console.warn(`Menu image send failed for ${targetJid}:`, err2.message);
            }
          }
        }
      }
      if (!sentOk) {
        await reply(menuText);
      }
      break;
    }

    case 'ping': {
      const t0 = Date.now();
      const pingMsg = await reply(`🏓 Pong! Checking...`);
      const latency = Math.max(1, Date.now() - t0);
      const uptime = formatUptimeShort(process.uptime());
      const detail =
        `🏓 *PONG!*\n` +
        `⚡ Latency: *${latency} ms*\n` +
        `⏱ Uptime: *${uptime}*\n` +
        `🌐 Mode: *${globalSettings.mode.toUpperCase()}*`;
      if (pingMsg?.key) {
        await sock.sendMessage(from, { text: detail, edit: pingMsg.key }).catch(() => reply(detail));
      } else {
        await reply(detail);
      }
      break;
    }

    case 'botstatus': {
      const uptimeMin = Math.floor(process.uptime() / 60);
      const statusText = [
        `*TANZA-MD STATUS*`,
        `Hali: ${sock.user ? 'Imeunganishwa (LIVE)' : 'Haijaunganishwa'}`,
        `Jina: ${sock.user?.name || config.botName}`,
        `Namba: ${getBareNumber(sock.user?.id || '') || 'N/A'}`,
        `Mode: ${globalSettings.mode.toUpperCase()}`,
        `Anti-Kick: ${globalSettings.antiKickEnabled ? 'ON' : 'OFF'}`,
        `Auto-Rejoin: ${globalSettings.autoRejoinEnabled ? 'ON' : 'OFF'}`,
        `Tanza-AI PM: ${globalSettings.autoAiPrivate ? 'ON' : 'OFF'}`,
        `Uptime: ${uptimeMin} min`,
      ].join('\n');
      await reply(statusText);
      break;
    }

    // --- Owner Mode & Governance ---
    case 'public':
      if (!(await requireOwner())) return;
      await updateSetting('global', { mode: 'public' });
      await reply('Tanza-MD sasa ipo kwenye *PUBLIC MODE*. Watu wote wanaweza kutumia amri.');
      break;

    case 'private':
      if (!(await requireOwner())) return;
      await updateSetting('global', { mode: 'private' });
      await reply('Tanza-MD sasa ipo kwenye *PRIVATE MODE*. Mmiliki pekee ndiye anayeweza kutumia amri.');
      break;

    case 'setowner': {
      if (!(await requireOwner())) return;
      const newOwner = config.normalizePhone(args[0] || '');
      if (!newOwner || newOwner.length < 9) {
        return reply(`Tumia: ${prefix}setowner 255712345678`);
      }
      await updateSetting('global', { ownerNumber: newOwner });
      await reply(`Namba ya mmiliki imebadilishwa kuwa: *${newOwner}*`);
      break;
    }

    case 'antiguard':
      if (!(await requireOwner())) return;
      if (args[0] === 'on') {
        await updateSetting('global', {
          antiKickEnabled: true,
          antiRogueAdminEnabled: true,
          allowOwnerBypassProtection: false,
        });
        await reply('Anti-Kick & Anti-Rogue Admin Lockdown IMEWASHWA.');
      } else if (args[0] === 'off') {
        await updateSetting('global', {
          antiKickEnabled: false,
          allowOwnerBypassProtection: true,
        });
        await reply('Anti-Kick IMEZIMWA kwa muda na mmiliki.');
      } else {
        await reply(`Tumia: ${prefix}antiguard on|off`);
      }
      break;

    case 'autorejoin':
      if (!(await requireOwner())) return;
      if (args[0] === 'on') {
        await updateSetting('global', { autoRejoinEnabled: true });
        await reply('Auto-Rejoin IMEWASHWA.');
      } else if (args[0] === 'off') {
        await updateSetting('global', { autoRejoinEnabled: false });
        await reply('Auto-Rejoin IMEZIMWA.');
      } else {
        await reply(`Tumia: ${prefix}autorejoin on|off`);
      }
      break;

    case 'aigroup':
      if (!(await requireOwner())) return;
      if (args[0] === 'on') {
        await updateSetting('global', { autoAiGroup: true });
        await reply('Tanza-AI kwenye group IMEWASHWA.');
      } else if (args[0] === 'off') {
        await updateSetting('global', { autoAiGroup: false });
        await reply('Tanza-AI kwenye group IMEZIMWA (itafanya kazi private pekee).');
      } else {
        await reply(`Tumia: ${prefix}aigroup on|off`);
      }
      break;

    case 'pair': {
      if (!(await requireOwner())) return;
      if (args[0]?.toLowerCase() === 'list') {
        const list = await listPairedAiUsers();
        if (!list.length) return reply('Hakuna mtu aliyeshirikishwa Tanza-AI bado.');
        const lines = list.map((p, i) => `${i + 1}. ${p}`);
        return reply(`*Waliounganishwa na Tanza-AI (${list.length})*\n\n${lines.join('\n')}`);
      }
      const ctx = m.message?.extendedTextMessage?.contextInfo;
      const targetJid = ctx?.mentionedJid?.[0] || ctx?.participant || toJid(args[0]);
      if (!targetJid) {
        return reply(`Tumia: ${prefix}pair 255712345678\nAu tag mtu / reply ujumbe wake na ${prefix}pair`);
      }
      const result = await addPairedAiUser(targetJid);
      if (!result.ok) return reply(result.error);
      if (result.alreadyPaired) {
        return reply(`Namba *${result.phone}* tayari imeshirikishwa Tanza-AI yako.`);
      }
      await reply(
        `Imefanikiwa! *${result.phone}* sasa anaweza kutumia *Tanza-AI* yako kwenye inbox (PM) na amri za AI (${prefix}ai, ${prefix}powerful, ${prefix}voice, ${prefix}translate, ${prefix}code, ${prefix}image).\n\n` +
          `Kuondoa ruhusa: ${prefix}unpair ${result.phone}`
      );
      try {
        await sock.sendMessage(toJid(result.phone), {
          text:
            `Habari! Mmiliki wa *Tanza-MD* amekushirikisha *Tanza-AI*.\n\n` +
            `Sasa unaweza kuuliza maswali moja kwa moja hapa inbox au kutumia amri kama *${prefix}ai*, *${prefix}powerful*, *${prefix}translate*, *${prefix}code*, *${prefix}voice*, na *${prefix}menu*.`,
        });
      } catch {
        // Ignore if direct message cannot be delivered immediately
      }
      break;
    }

    case 'unpair': {
      if (!(await requireOwner())) return;
      const ctx = m.message?.extendedTextMessage?.contextInfo;
      const targetJid = ctx?.mentionedJid?.[0] || ctx?.participant || toJid(args[0]);
      if (!targetJid) {
        return reply(`Tumia: ${prefix}unpair 255712345678 au tag mtu.`);
      }
      const result = await removePairedAiUser(targetJid);
      if (!result.ok) return reply(result.error);
      await reply(`Ruhusa ya Tanza-AI imeondolewa kwa *${result.phone}*.`);
      break;
    }

    case 'paired': {
      if (!(await requireOwner())) return;
      const list = await listPairedAiUsers();
      if (!list.length) return reply('Hakuna mtu aliyeshirikishwa Tanza-AI bado.');
      const lines = list.map((p, i) => `${i + 1}. ${p}`);
      await reply(`*Waliounganishwa na Tanza-AI (${list.length})*\n\n${lines.join('\n')}`);
      break;
    }

    case 'lockdown':
      if (!(await requireOwner())) return;
      if (!isGroup) return reply('Tumia amri hii ndani ya group.');
      if (args[0] === 'off') {
        liftGroupLockdown(sock, from);
        await reply('Lockdown ya group hili imeondolewa na group limefunguliwa.');
      } else {
        await reply(`Tumia: ${prefix}lockdown off`);
      }
      break;

    case 'ban': {
      if (!(await requireOwner())) return;
      const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const targetJid = mentioned || toJid(args[0]);
      if (!targetJid) return reply(`Tumia: ${prefix}ban @user sababu`);
      const reason = args.slice(mentioned ? 0 : 1).join(' ') || 'Kuvunja sheria za group';
      await updateUser(targetJid, { banned: true, banReason: reason, bannedAt: new Date() });
      if (isGroup && (await isGroupAdmin(sock, from, getBotJid(sock)))) {
        try {
          await sock.groupParticipantsUpdate(from, [targetJid], 'remove');
        } catch {}
      }
      await reply(`Akaunti ya @${getBareNumber(targetJid)} imefungiwa.\nSababu: ${reason}`);
      break;
    }

    case 'unban': {
      if (!(await requireOwner())) return;
      const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const targetJid = mentioned || toJid(args[0]);
      if (!targetJid) return reply(`Tumia: ${prefix}unban 255712345678`);
      await updateUser(targetJid, { banned: false, warnings: 0, banReason: '', bannedAt: null, apologyPending: false });
      await reply(`Akaunti ya ${getBareNumber(targetJid)} imefunguliwa.`);
      break;
    }

    case 'approve': {
      if (!(await requireOwner())) return;
      const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const target = mentioned || args[0];
      if (!target) return reply(`Tumia: ${prefix}approve @user au ${prefix}approve 255712345678`);
      const result = await approveAndRestoreAdmin(sock, isGroup ? from : null, target);
      if (!result.ok) return reply(result.error);
      await reply(
        `Msamaha umeidhinishwa kwa ${result.phone}.` +
          (result.promotedOnWhatsApp ? ' Amerudishwa kuwa admin.' : ' Akaunti imefunguliwa.')
      );
      break;
    }

    case 'banned': {
      if (!(await requireOwner())) return;
      const banned = listBannedUsers();
      if (!banned.length) return reply('Hakuna user aliyefungiwa sasa hivi.');
      const lines = banned.map((u, i) => `${i + 1}. ${u.phone} — ${u.banReason}`);
      await reply(`*Akaunti Zilizofungiwa (${banned.length})*\n\n${lines.join('\n')}`);
      break;
    }

    case 'apologies': {
      if (!(await requireOwner())) return;
      const pending = [];
      for (const guard of listGroupGuards()) {
        for (const a of guard.suspendedAdmins) {
          if (!a.restored && a.apologized) {
            pending.push(`${a.phone} (${guard.subject}): "${a.apologyText}"`);
          }
        }
      }
      if (!pending.length) return reply('Hakuna maombi ya msamaha yanayosubiri.');
      await reply(`*Maombi ya Msamaha*\n\n${pending.join('\n\n')}`);
      break;
    }

    // --- Tanza-AI Commands ---
    case 'aipm':
    case 'aichat':
    case 'pauseai': {
      if (!(await requireOwner())) return;
      const arg = (args[0] || '').toLowerCase();
      if (arg === 'on' || arg === 'resume') {
        await updateSetting('global', { autoAiPrivate: true });
        return reply('✅ Tanza-AI inbox chat *IMEWASHWA*.');
      }
      if (arg === 'off' || arg === 'pause' || arg === 'stop') {
        await updateSetting('global', { autoAiPrivate: false });
        return reply('⏸️ Tanza-AI inbox chat *IMESITISHWA* kwa muda.');
      }
      return reply(`Tanza-AI PM sasa ipo *${globalSettings.autoAiPrivate ? 'ON' : 'OFF'}*.\nTumia: ${prefix}aipm on | off`);
    }

    case 'voicereply': {
      if (!(await requireOwner())) return;
      const arg = (args[0] || '').toLowerCase();
      if (arg === 'on' || arg === 'off') {
        const enabled = arg === 'on';
        await updateSetting('global', { autoVoiceReply: enabled });
        return reply(
          enabled
            ? `🎙️ Majibu ya sauti ya kiume nzito (*${config.tanzaAi.defaultMaleVoice}*) *YAMEWASHWA* (2 coins / jibu).`
            : '🔇 Majibu ya sauti ya AI *YAMEZIMWA* (sasa itajibu kwa maandishi).'
        );
      }
      return reply(
        `Auto Voice Reply sasa ipo *${globalSettings.autoVoiceReply ? 'ON' : 'OFF'}* (${config.tanzaAi.defaultMaleVoice}).\n` +
        `Tumia: ${prefix}voicereply on | off`
      );
    }

    case 'ai':
    case 'tanza': {
      if (!args.length) return reply(`Tumia: ${prefix}ai swali lako`);
      if (!(await requireAiCoin(1))) return;
      await reply('Tanza-AI inafikiria...');
      const res = await askTextAI(args.join(' '));
      if (!res.ok) return reply(`Hitilafu ya Tanza-AI: ${res.error}`);
      const answer = res.data?.response || JSON.stringify(res.data);
      const remaining = await spendAiCoin(1);
      if (globalSettings.autoVoiceReply) {
        const voiceRes = await textToVoice(answer.slice(0, 700), 'sw-TZ', config.tanzaAi.defaultMaleVoice || 'Charon');
        if (voiceRes.ok && voiceRes.data?.audio_base64) {
          const audioBuffer = Buffer.from(voiceRes.data.audio_base64, 'base64');
          await sock.sendMessage(
            from,
            { audio: audioBuffer, mimetype: voiceRes.data?.mime_type || 'audio/wav', ptt: true },
            { quoted: m }
          );
          break;
        }
      }
      await reply(answer + (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : ''));
      break;
    }

    case 'powerful': {
      if (!args.length) return reply(`Tumia: ${prefix}powerful swali lako la kina`);
      if (!(await requireAiCoin(2))) return;
      await reply('Tanza-AI Powerful inachambua...');
      const res = await askPowerfulAI(args.join(' '));
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin(2);
      await reply(
        (res.data?.response || JSON.stringify(res.data)) +
          (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
      );
      break;
    }

    case 'voice': {
      if (!args.length) return reply(`Tumia: ${prefix}voice maandishi ya kubadili kuwa sauti`);
      if (!(await requireAiCoin(2))) return;
      await reply(`Inatengeneza sauti ya kiume (${config.tanzaAi.defaultMaleVoice || 'Charon'})...`);
      const res = await textToVoice(args.join(' '), 'sw-TZ', config.tanzaAi.defaultMaleVoice || 'Charon');
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const b64 = res.data?.audio_base64;
      if (!b64) return reply('Hakuna audio iliyorudishwa na Tanza-AI.');
      const audioBuffer = Buffer.from(b64, 'base64');
      await sock.sendMessage(
        from,
        { audio: audioBuffer, mimetype: res.data?.mime_type || 'audio/wav', ptt: true },
        { quoted: m }
      );
      await spendAiCoin(2);
      break;
    }

    case 'transcribe':
    case 'vtt':
    case 'stt':
    case 'totext':
    case 'soma': {
      if (!downloadMediaBuffer) return reply('Mfumo wa kupakua voice note hauko tayari.');
      const unwrapInner = (rawMsg) => {
        let cur = rawMsg;
        for (let i = 0; i < 6 && cur; i++) {
          if (cur.ephemeralMessage?.message) cur = cur.ephemeralMessage.message;
          else if (cur.viewOnceMessage?.message) cur = cur.viewOnceMessage.message;
          else if (cur.viewOnceMessageV2?.message) cur = cur.viewOnceMessageV2.message;
          else if (cur.viewOnceMessageV2Extension?.message) cur = cur.viewOnceMessageV2Extension.message;
          else if (cur.documentWithCaptionMessage?.message) cur = cur.documentWithCaptionMessage.message;
          else break;
        }
        return cur || {};
      };
      const unwrappedMsg = unwrapInner(m.message);
      const contextInfo =
        unwrappedMsg.extendedTextMessage?.contextInfo ||
        unwrappedMsg.imageMessage?.contextInfo ||
        unwrappedMsg.videoMessage?.contextInfo ||
        unwrappedMsg.audioMessage?.contextInfo ||
        null;
      const quotedMsg = unwrapInner(contextInfo?.quotedMessage);
      const targetAudio =
        quotedMsg.audioMessage ||
        unwrappedMsg.audioMessage ||
        (quotedMsg.documentMessage && String(quotedMsg.documentMessage.mimetype || '').startsWith('audio/')
          ? quotedMsg.documentMessage
          : null);
      if (!targetAudio) {
        return reply(`Reply kwenye *voice note* (hata ndani ya group) kisha andika *${prefix}vtt* au *${prefix}transcribe*.`);
      }
      if (!(await requireAiCoin(2))) return;
      const reqLang = ['sw', 'en', 'auto', 'fr', 'ar'].includes(String(args[0] || '').toLowerCase())
        ? String(args[0]).toLowerCase()
        : 'sw';
      await reply('🎧 Inasikiliza na kubadilisha voice kuwa maandishi...');
      try {
        const dlType = targetAudio === quotedMsg.documentMessage ? 'document' : 'audio';
        const audioBuf = await downloadMediaBuffer(targetAudio, dlType);
        const rawMime = String(targetAudio.mimetype || 'audio/ogg').split(';')[0].trim() || 'audio/ogg';
        const res = await transcribeAudio(audioBuf.toString('base64'), rawMime, reqLang);
        if (!res.ok) return reply(`Hitilafu ya kusoma voice: ${res.error}`);
        const remaining = await spendAiCoin(2);
        const text = String(
          res.data?.text ||
            res.data?.transcription ||
            res.data?.transcript ||
            ''
        ).trim() || 'Hakuna maneno yaliyosikika vizuri.';
        const durSec = Number(targetAudio.seconds || 0);
        const durLabel = durSec > 0 ? ` (${durSec}s)` : '';
        await reply(
          `📝 *Voice to Text${durLabel}:*\n\n${text}` +
            (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
        );
      } catch (err) {
        await reply(`Imeshindwa kusoma voice note: ${err.message}`);
      }
      break;
    }

    case 'translate': {
      const targetLang = args[0];
      const textToTranslate = args.slice(1).join(' ');
      if (!targetLang || !textToTranslate) {
        return reply(`Tumia: ${prefix}translate en Habari yako Tanzania`);
      }
      if (!(await requireAiCoin(1))) return;
      const res = await translateText(textToTranslate, targetLang, 'auto');
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin(1);
      await reply(
        (res.data?.translated_text || JSON.stringify(res.data)) +
          (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
      );
      break;
    }

    case 'code': {
      const lang = args[0] || 'typescript';
      const prompt = args.slice(1).join(' ');
      if (!prompt) return reply(`Tumia: ${prefix}code typescript function ya kuhesabu kodi`);
      if (!(await requireAiCoin(1))) return;
      const res = await generateCode(prompt, lang);
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin(1);
      await reply(
        `*Code (${res.data?.language || lang})*\n\`\`\`${lang}\n${res.data?.code || ''}\n\`\`\`\n${res.data?.explanation || ''}` +
          (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
      );
      break;
    }

    case 'image': {
      if (!args.length) return reply(`Tumia: ${prefix}image Kilimanjaro at sunrise`);
      if (!(await requireAiCoin(2))) return;
      const res = await generateVectorImage(args.join(' '));
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin(2);
      await reply(
        `*Tanza-AI Vector Blueprint*\n${res.data?.refined_prompt || ''}\n\nMode: ${res.data?.mode || 'vector_blueprint'}` +
          (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
      );
      break;
    }

    case 'video': {
      if (!args.length) return reply(`Tumia: ${prefix}video Smooth drone over Mount Kilimanjaro sunrise`);
      if (!(await requireAiCoin(10))) return;
      await reply('🎬 Inatengeneza video yako (inaweza kuchukua sekunde chache)...');
      const res = await generateVideo(args.join(' '), { aspect_ratio: '16:9', duration: '5s', resolution: '720p' });
      if (!res.ok) return reply(`Hitilafu ya Video Studio: ${res.error}`);
      const b64 = res.data?.video_base64;
      if (!b64) return reply('Hakuna video iliyorudishwa na Tanza-AI.');
      const videoBuf = Buffer.from(b64, 'base64');
      await sock.sendMessage(
        from,
        {
          video: videoBuf,
          mimetype: res.data?.mime_type || 'video/mp4',
          caption: `🎬 *Tanza-AI Video Studio*\n${args.join(' ')}`,
        },
        { quoted: m }
      );
      await spendAiCoin(10);
      break;
    }

    case 'shield': {
      if (!(await requireOwner())) return;
      if (!args.length) return reply(`Tumia: ${prefix}shield payload au code snippet`);
      const res = await runShieldScan({
        payload: args.join(' '),
        target_url: from,
        client_ip: '0.0.0.0',
        auto_block: false,
      });
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const d = res.data;
      await reply(
        `*Tanza-AI Shield*\n` +
          `Threat: ${d.threat_detected ? 'YES' : 'NO'}\n` +
          `Severity: ${d.severity || 'low'}\n` +
          `Risk Score: ${d.risk_score ?? 0}/100\n` +
          `Summary: ${d.summary || 'Scan complete'}`
      );
      break;
    }

    case 'shieldlog': {
      if (!(await requireOwner())) return;
      const res = await getShieldTerminal();
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const lines = (res.data?.terminal_lines || []).slice(0, 8);
      await reply(
        `*Tanza-AI Shield Terminal*\nBlocked IPs: ${res.data?.stats?.blocked_ips ?? 0}\n\n` +
          (lines.length ? lines.join('\n') : 'Hakuna matukio ya hatari.')
      );
      break;
    }

    // --- Group Management ---
    case 'kick': {
      if (!(await requireGroupAdminAndBotAdmin())) return;
      const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const userToKick = mentioned || toJid(args[0]);
      if (!userToKick) return reply('Tag au weka namba ya kumtoa.');
      if (isOwner(userToKick, sock, globalSettings)) return reply('Siwezi kumtoa mmiliki wa bot.');
      await sock.groupParticipantsUpdate(from, [userToKick], 'remove');
      await reply('Tayari ameshondolewa.');
      break;
    }

    case 'add': {
      if (!(await requireGroupAdminAndBotAdmin())) return;
      const userToAdd = toJid(args[0]);
      if (!userToAdd) return reply('Weka namba ya kuongeza.');
      await sock.groupParticipantsUpdate(from, [userToAdd], 'add');
      await reply('Tayari ameongezwa.');
      break;
    }

    case 'promote': {
      if (!(await requireGroupAdminAndBotAdmin())) return;
      const userToPromote = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || toJid(args[0]);
      if (!userToPromote) return reply('Tag mtu wa kumfanya admin.');
      await sock.groupParticipantsUpdate(from, [userToPromote], 'promote');
      await reply('Amepandishwa kuwa admin.');
      break;
    }

    case 'demote': {
      if (!(await requireGroupAdminAndBotAdmin())) return;
      const userToDemote = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || toJid(args[0]);
      if (!userToDemote) return reply('Tag admin wa kumshusha.');
      if (isOwner(userToDemote, sock, globalSettings)) return reply('Siwezi kumshusha mmiliki wa bot.');
      await sock.groupParticipantsUpdate(from, [userToDemote], 'demote');
      await reply('Ameshushwa kutoka uadmin.');
      break;
    }

    case 'open':
      if (!(await requireGroupAdminAndBotAdmin())) return;
      await sock.groupSettingUpdate(from, 'not_announcement');
      await reply('Group limefunguliwa kwa wanachama wote.');
      break;

    case 'close':
      if (!(await requireGroupAdminAndBotAdmin())) return;
      await sock.groupSettingUpdate(from, 'announcement');
      await reply('Group limefungwa kwa admins tu.');
      break;

    case 'groupname':
      if (!(await requireGroupAdminAndBotAdmin())) return;
      if (!args.length) return reply('Weka jina jipya.');
      await sock.groupUpdateSubject(from, args.join(' '));
      await reply('Jina la group limebadilishwa.');
      break;

    case 'groupdesc':
      if (!(await requireGroupAdminAndBotAdmin())) return;
      if (!args.length) return reply('Weka maelezo mapya.');
      await sock.groupUpdateDescription(from, args.join(' '));
      await reply('Maelezo ya group yamebadilishwa.');
      break;

    case 'tagall': {
      if (!isGroup) return reply('Amri hii inafanya kazi kwenye group tu.');
      if (!senderIsOwner && !(await isGroupAdmin(sock, from, sender))) return reply('Wewe si admin.');
      const metadata = await sock.groupMetadata(from);
      const participants = metadata.participants.map((p) => p.id);
      const msg = args.length ? args.join(' ') : 'Taarifa kwa wanachama wote';
      await sock.sendMessage(from, { text: msg, mentions: participants });
      break;
    }

    case 'groupinfo': {
      if (!isGroup) return reply('Amri hii inafanya kazi kwenye group tu.');
      const meta = await sock.groupMetadata(from);
      const info =
        `*JINA:* ${meta.subject}\n` +
        `*ADMINS:* ${meta.participants.filter((p) => p.admin).length}\n` +
        `*WASHIRIKI:* ${meta.participants.length}\n` +
        `*MAELEZO:* ${meta.desc || 'Hakuna'}`;
      await reply(info);
      break;
    }

    case 'link': {
      if (!isGroup) return reply('Amri hii inafanya kazi kwenye group tu.');
      if (!(await isGroupAdmin(sock, from, getBotJid(sock)))) return reply('Tanza-MD lazima awe admin.');
      const code = await sock.groupInviteCode(from);
      await reply(`https://chat.whatsapp.com/${code}`);
      break;
    }

    case 'resetlink':
      if (!(await requireGroupAdminAndBotAdmin())) return;
      await sock.groupRevokeInvite(from);
      await reply('Link ya group imebadilishwa.');
      break;

    // --- Settings ---
    case 'react':
      if (!(await requireOwner())) return;
      if (args[0] === 'on' || args[0] === 'off') {
        await updateSetting(from, { react: args[0] === 'on' });
        await reply(`Auto-React ${args[0] === 'on' ? 'imewashwa' : 'imezimwa'}.`);
      } else {
        await reply(`Tumia: ${prefix}react on|off`);
      }
      break;

    case 'statusview':
    case 'autostatusview':
      if (!(await requireOwner())) return;
      if (args[0] === 'on' || args[0] === 'off') {
        await updateSetting('global', { statusview: args[0] === 'on' });
        await reply(`👁️ Status Auto-View ${args[0] === 'on' ? 'imewashwa' : 'imezimwa'}.`);
      } else {
        await reply(`Hali ya Status Auto-View: *${globalSettings.statusview ? 'ON' : 'OFF'}*\nTumia: *${prefix}statusview on|off*`);
      }
      break;

    case 'statusreact':
    case 'autostatusreact': {
      if (!(await requireOwner())) return;
      const val = String(args[0] || '').trim();
      if (!val || val.toLowerCase() === 'status') {
        return reply(
          `❤️ *Status Auto-React*\n` +
          `Hali: *${globalSettings.statusreact !== false ? 'ON ✅' : 'OFF'}*\n` +
          `Emoji: *${globalSettings.statusreactemoji || 'auto'}*\n\n` +
          `Tumia:\n` +
          `• *${prefix}statusreact on*\n` +
          `• *${prefix}statusreact off*\n` +
          `• *${prefix}statusreact auto* (emoji mchanganyiko)\n` +
          `• *${prefix}statusreact 🔥* (emoji maalum)`
        );
      }
      if (val.toLowerCase() === 'on' || val.toLowerCase() === 'off') {
        await updateSetting('global', { statusreact: val.toLowerCase() === 'on', ...(val.toLowerCase() === 'on' ? { statusview: true } : {}) });
        return reply(`❤️ Status Auto-React *${val.toLowerCase() === 'on' ? 'IMEWASHWA (pamoja na Auto-View)' : 'IMEZIMWA'}*.`);
      }
      if (val.toLowerCase() === 'auto') {
        await updateSetting('global', { statusreact: true, statusreactemoji: 'auto', statusview: true });
        return reply('❤️ Status Auto-React imewekwa *AUTO* (inatumia emoji mchanganyiko).');
      }
      const cleanEmoji = val.slice(0, 8);
      await updateSetting('global', { statusreact: true, statusreactemoji: cleanEmoji, statusview: true });
      return reply(`❤️ Status Auto-React imewekwa kutumia emoji *${cleanEmoji}*.`);
    }

    case 'antiban': {
      if (!(await requireOwner())) return;
      const sub = String(args[0] || 'status').trim().toLowerCase();
      if (sub === 'on' || sub === 'normal') {
        await updateSetting('global', { antiBanEnabled: true, antiBanMode: 'normal' });
        const st = getAntiBanStatus(sock, { antiBanEnabled: true, antiBanMode: 'normal' });
        return reply(
          `🛡️ *Anti-Ban Protection: IMEWASHWA (NORMAL)*\n` +
          `• Kikomo: *${st.maxPerMinute} msgs/dakika*\n` +
          `• Kasi ya ubinadamu: *450–1200ms*\n` +
          `• Kuzuia spam ya ujumbe unaojirudia: *ON*\n` +
          `• Hatari ya sasa: *${st.riskLevel}*`
        );
      }
      if (sub === 'strict' || sub === 'strong' || sub === 'max') {
        await updateSetting('global', { antiBanEnabled: true, antiBanMode: 'strict' });
        return reply(
          `🛡️ *Anti-Ban Protection: STRICT (Nguvu Zaidi)*\n` +
          `• Kikomo: *10 msgs/dakika*\n` +
          `• Kasi ya ubinadamu: *1.2–2.8 sekunde*\n` +
          `• Bora kwa namba mpya au zilizo karibu na kikomo.`
        );
      }
      if (sub === 'off') {
        await updateSetting('global', { antiBanEnabled: false, antiBanMode: 'off' });
        return reply('⚠️ Anti-Ban pacing imezimwa. Tumia *' + prefix + 'antiban on* kuirudisha.');
      }
      if (sub === 'reset') {
        resetAntiBanCounters(sock);
        return reply('✅ Takwimu na cooldown za Anti-Ban zimefanywa upya.');
      }
      const st = getAntiBanStatus(sock, globalSettings);
      return reply(
        `🛡️ *Hali ya Ulinzi (Anti-Ban)*\n` +
        `• Hali: *${st.enabled ? `ON (${st.mode.toUpperCase()})` : 'OFF'}*\n` +
        `• Kiwango cha hatari: *${st.riskLevel}*\n` +
        `• Ujumbe dakika hii: *${st.messagesLastMinute}${st.maxPerMinute ? ` / ${st.maxPerMinute}` : ''}*\n` +
        `• Zilizopunguzwa kasi: *${st.throttledCount}*\n` +
        `• Maonyo ya mtandao: *${st.warningsCount}*\n` +
        (st.cooldownRemainingSec > 0 ? `• Cooldown: *${st.cooldownRemainingSec}s*\n` : '') +
        `\nAmri:\n` +
        `• *${prefix}antiban on* (ulinzi wa kawaida)\n` +
        `• *${prefix}antiban strict* (ulinzi mkali zaidi)\n` +
        `• *${prefix}antiban off*\n` +
        `• *${prefix}antiban reset*\n\n` +
        `_Kumbuka: Hakuna bot inayotoa kinga ya 100%, lakini ulinzi huu unapunguza sana hatari ya kufungiwa._`
      );
    }

    case 'setprefix':
    case 'prefix': {
      if (!senderIsThisBotOwner) {
        return reply('🔒 Mmiliki wa bot hii pekee ndiye anayeweza kubadilisha prefix yake.');
      }
      const rawArg = String(args[0] || '').trim();
      const defaultFallback = String(globalSettings.prefix || config.prefix || '.').trim() || '.';
      if (!rawArg || rawArg.toLowerCase() === 'status') {
        const curPrefix = await getBotPrefix(sessionId, defaultFallback);
        return reply(
          `🔤 *Prefix ya Bot Yako:* \`${curPrefix}\`\n\n` +
          `Kubadilisha (kwa bot *yako pekee*, haiathiri wengine):\n` +
          `• *${curPrefix}setprefix !*\n` +
          `• *${curPrefix}setprefix #*\n` +
          `• *${curPrefix}setprefix /*\n` +
          `• *${curPrefix}setprefix reset* (kurudi kwenye \`${defaultFallback}\`)`
        );
      }
      if (['reset', 'default', 'clear'].includes(rawArg.toLowerCase())) {
        const resetRes = await clearBotPrefix(sessionId, defaultFallback);
        return reply(
          `✅ Prefix ya *bot yako pekee* imerudishwa kuwa \`${resetRes.prefix}\`.\n` +
          `Mfano: *${resetRes.prefix}menu*`
        );
      }
      const saved = await setBotPrefix(sessionId, rawArg);
      if (!saved.ok) return reply(`⚠️ ${saved.error}`);
      return reply(
        `✅ *Prefix ya Bot Yako Imebadilishwa!*\n` +
        `Prefix mpya: \`${saved.prefix}\`\n\n` +
        `• Inatumika kwenye *bot yako pekee* (haiwaathiri watumiaji wengine).\n` +
        `• Mfano: *${saved.prefix}menu* · *${saved.prefix}ping*\n` +
        `• Kurudisha ya awali: *${saved.prefix}setprefix reset*`
      );
    }

    case 'autotyping':
    case 'typing': {
      if (!(await requireOwner())) return;
      const sub = String(args[0] || 'status').trim().toLowerCase();
      if (sub === 'on' || sub === 'off') {
        const enable = sub === 'on';
        await updateSetting('global', { autoTyping: enable });
        if (enable && typeof sock?.sendPresenceUpdate === 'function') {
          try { await sock.sendPresenceUpdate('composing', from); } catch {}
        }
        return reply(
          enable
            ? '⌨️ *Auto-Typing: IMEWASHWA ✅*\nBot sasa itaonyesha *"typing..."* kabla ya kujibu kila amri.'
            : '⌨️ *Auto-Typing: IMEZIMWA.*'
        );
      }
      return reply(
        `⌨️ *Auto-Typing Status:* *${globalSettings.autoTyping !== false ? 'ON ✅' : 'OFF'}*\n` +
        `Tumia:\n• *${prefix}autotyping on*\n• *${prefix}autotyping off*`
      );
    }

    case 'weather':
    case 'halihewa':
    case 'hewa':
    case 'clima':
    case 'forecast': {
      const place = args.join(' ').trim() || 'Dar es Salaam';
      try {
        const res = await getWeatherReport(place);
        if (!res.ok) return reply(`⚠️ ${res.error}`);
        await reply(res.text);
      } catch (err) {
        await reply(`Imeshindwa kupata hali ya hewa: ${err.message}`);
      }
      break;
    }

    case 'repo':
    case 'deploy':
    case 'botlink': {
      const connectUrl = getPublicConnectUrl(globalSettings, runtimeBaseUrl) || 'https://ais-pre-4kmzmjlx5h2c6xvxkrzgos-13447780219.europe-west1.run.app/connect';
      await reply(
        `🚀 *${config.botName} — Deploy & Connect*\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `Unganisha WhatsApp yako bure (Pair Code au QR Scan):\n` +
        `🔗 *Link ya Connect:* ${connectUrl}\n\n` +
        `👥 *Official Group:*\n${config.officialGroupInvite}\n\n` +
        `📢 *Official Channel (TANZA-MD v2):*\n${config.officialChannelUrl}\n\n` +
        `_Kila mtumiaji anapata bot yake binafsi na prefix yake mwenyewe (${prefix}setprefix)._`
      );
      break;
    }

    case 'news':
    case 'habari': {
      const scope = args.join(' ').trim();
      try {
        const res = await getNewsReport(scope);
        if (!res.ok) return reply(`⚠️ ${res.error}`);
        await reply(res.text);
      } catch (err) {
        await reply(`Imeshindwa kupata habari: ${err.message}`);
      }
      break;
    }

    case 'statuscomment':
      if (!(await requireOwner())) return;
      if (args[0] === 'on' || args[0] === 'off') {
        await updateSetting('global', { statuscomment: args[0] === 'on' });
        await reply(`Status Auto-Comment ${args[0] === 'on' ? 'imewashwa' : 'imezimwa'}.`);
      } else {
        await reply(`Tumia: ${prefix}statuscomment on|off`);
      }
      break;

    case 'setstatusreply':
      if (!(await requireOwner())) return;
      if (!args.length) return reply('Weka ujumbe wa reply.');
      await updateSetting('global', { statusreply: args.join(' ') });
      await reply('Ujumbe wa status reply umehifadhiwa.');
      break;

    // --- Direct DjMwanga Audio Search (NO YouTube, NO link shown) ---
    case 'audio': {
      if (!args.length) return reply(`Tumia: ${prefix}audio alikiba`);
      const query = args.join(' ').trim();
      await reply(`🎵 Inatafuta wimbo wa *${query}*...`);
      try {
        const result = await searchDjMwangaFirstAudio(query);
        if (result?.buffer) {
          const niceTitle = result.title || query;
          await sock.sendMessage(
            from,
            {
              audio: result.buffer,
              mimetype: result.mimetype || 'audio/mpeg',
              ptt: false,
              fileName: `${niceTitle}.mp3`,
            },
            { quoted: m }
          );
          break;
        }
        if (result?.mp3Url) {
          await sock.sendMessage(
            from,
            {
              audio: { url: result.mp3Url },
              mimetype: 'audio/mpeg',
              ptt: false,
              fileName: `${result.title || query}.mp3`,
            },
            { quoted: m }
          );
          break;
        }
        await reply(`Samahani, wimbo wa *${query}* haujapatikana sasa hivi. Jaribu kuandika jina la msanii au wimbo kamili.`);
      } catch (err) {
        await reply(`Imeshindwa kutuma audio: ${err.message}`);
      }
      break;
    }

    // --- Media Downloaders (Actual MP3 Audio & MP4 Video) ---
    case 'play':
    case 'song':
    case 'mp3':
    case 'ytmp3': {
      if (!args.length) return reply(`Tumia: ${prefix}play jina la wimbo au link ya YouTube`);
      const query = args.join(' ');
      await reply(`🎵 Inatafuta na kupakua audio ya *${query}*...`);
      try {
        const result = await resolveAndDownloadMp3(query);
        if (result?.buffer) {
          const niceTitle = result.title || query;
          await sock.sendMessage(
            from,
            {
              audio: result.buffer,
              mimetype: result.mimetype || 'audio/mpeg',
              ptt: false,
              fileName: `${niceTitle}.mp3`,
            },
            { quoted: m }
          );
          break;
        }
        if (result?.mp3Url) {
          await sock.sendMessage(
            from,
            {
              audio: { url: result.mp3Url },
              mimetype: 'audio/mpeg',
              ptt: false,
              fileName: `${result.title || 'tanza-audio'}.mp3`,
            },
            { quoted: m }
          );
          break;
        }
        await reply(`Samahani, imeshindwa kupata audio MP3 kwa *${query}*. Jaribu *${prefix}audio ${query}*.`);
      } catch (err) {
        await reply(`Imeshindwa kutuma audio MP3: ${err.message}`);
      }
      break;
    }

    case 'mp4':
    case 'ytmp4':
    case 'yt': {
      if (!args.length) return reply(`Tumia: ${prefix}mp4 jina la video au link ya YouTube/TikTok`);
      const query = args.join(' ');
      await reply(`🎬 Inapakua video MP4 ya *${query}*...`);
      try {
        const result = await resolveAndDownloadMp4(query);
        if (result?.buffer) {
          await sock.sendMessage(
            from,
            {
              video: result.buffer,
              mimetype: 'video/mp4',
              caption: `🎬 *${result.title || query}*`,
            },
            { quoted: m }
          );
          break;
        }
        if (result?.videoUrl) {
          await sock.sendMessage(
            from,
            {
              video: { url: result.videoUrl },
              mimetype: 'video/mp4',
              caption: `🎬 *${result.title || query}*`,
            },
            { quoted: m }
          );
          break;
        }
        await reply(`Samahani, imeshindwa kupakua video MP4 kwa *${query}* sasa hivi. Jaribu link nyingine ya YouTube au TikTok.`);
      } catch (err) {
        await reply(`Imeshindwa kutuma video MP4: ${err.message}`);
      }
      break;
    }

    case 'apikey': {
      if (isGroup) {
        try { await sock.sendMessage(from, { delete: m.key }); } catch {}
        return reply('🔒 Kwa usalama wako, tuma amri ya *' + prefix + 'apikey* kwenye *Private Chat (DM)* pekee ili watu wasione key yako.');
      }
      const sub = String(args[0] || '').trim();
      const botSelfJid = getBotJid(sock);
      if (!sub || sub.toLowerCase() === 'status') {
        const currentKey = (await getUserTanzaApiKey(sender)) || (botSelfJid ? await getUserTanzaApiKey(botSelfJid) : '');
        if (!currentKey) {
          return reply(
            `🔑 *Tanza-AI API Key*\nHali: Inatumia key ya server (bado hujaweka yako).\n\n` +
            `Kuweka yako binafsi:\n*${prefix}apikey <api_key_yako>*\n` +
            `Kuifuta:\n*${prefix}apikey clear*`
          );
        }
        return reply(
          `🔑 *Tanza-AI API Key*\nHali: Imewekwa ✅ (\`${maskApiKey(currentKey)}\`)\n\n` +
          `Kuibadilisha:\n*${prefix}apikey <key_mpya>*\nKuifuta:\n*${prefix}apikey clear*`
        );
      }
      if (sub.toLowerCase() === 'clear' || sub.toLowerCase() === 'remove' || sub.toLowerCase() === 'del') {
        await clearUserTanzaApiKey(sender);
        if (botSelfJid && senderIsOwner) await clearUserTanzaApiKey(botSelfJid);
        return reply('✅ API key yako binafsi imefutwa. Bot sasa inatumia key ya server.');
      }
      const saved = await setUserTanzaApiKey(sender, sub);
      if (!saved.ok) return reply(`⚠️ ${saved.error}`);
      if (botSelfJid && senderIsOwner) {
        await setUserTanzaApiKey(botSelfJid, sub);
      }
      return reply(
        `✅ *API Key yako imehifadhiwa!* (\`${saved.masked}\`)\n` +
        `Bot yako sasa inatumia Tanza-AI API key yako binafsi kwenye amri zote za AI, Voice, Picha na Video.`
      );
    }

    case 'addgroup':
    case 'allowgroup': {
      if (!(await requireOwner())) return;
      const targetJid = String(args[0] || (isGroup ? from : '')).trim();
      if (!targetJid.endsWith('@g.us')) {
        return reply(`Tumia: *${prefix}addgroup 120363xxxxxxxx@g.us* (au andika ndani ya group).`);
      }
      const res = await addAllowedGroup(targetJid);
      if (!res.ok) return reply(res.error);
      await reply(`✅ Group limeongezwa! Bot sasa itajibu kwenye group hilo.\nJID: \`${res.groupJid}\`\nJumla ya groups: ${res.total}`);
      break;
    }

    case 'delgroup':
    case 'removegroup': {
      if (!(await requireOwner())) return;
      const targetJid = String(args[0] || (isGroup ? from : '')).trim();
      if (!targetJid.endsWith('@g.us')) {
        return reply(`Tumia: *${prefix}delgroup 120363xxxxxxxx@g.us*`);
      }
      const res = await removeAllowedGroup(targetJid);
      await reply(res.removed ? `🗑️ Group limeondolewa kwenye orodha.\n\`${res.groupJid}\`` : 'Group hilo halikuwepo kwenye orodha.');
      break;
    }

    case 'allowedgroups':
    case 'groups': {
      if (!(await requireOwner())) return;
      const list = await listAllowedGroups();
      if (!list.length) {
        return reply(`Hakuna groups zilizoongezwa bado.\nTumia *${prefix}addgroup <group_jid>* kuruhusu group kujibiwa.`);
      }
      await reply(`📋 *Groups Zilizoruhusiwa (${list.length})*\n` + list.map((g, i) => `${i + 1}. \`${g}\``).join('\n'));
      break;
    }

    case 'fb':
    case 'fbdl':
    case 'facebook':
    case 'fbreel': {
      const fbUrl = String(args[0] || '').trim();
      if (!fbUrl || !/^https?:\/\//i.test(fbUrl)) {
        return reply(`Tumia: *${prefix}fb https://www.facebook.com/reel/...* au link ya video ya Facebook.`);
      }
      await reply('📥 Inapakua video ya Facebook / Reel...');
      try {
        const result = await resolveFacebookVideo(fbUrl);
        if (result?.buffer) {
          await sock.sendMessage(
            from,
            {
              video: result.buffer,
              mimetype: 'video/mp4',
              caption: `📘 *${result.title || 'Facebook Video'}*`,
            },
            { quoted: m }
          );
          break;
        }
        if (result?.videoUrl) {
          await sock.sendMessage(
            from,
            {
              video: { url: result.videoUrl },
              mimetype: 'video/mp4',
              caption: `📘 *${result.title || 'Facebook Video'}*`,
            },
            { quoted: m }
          );
          break;
        }
        await reply('Samahani, imeshindwa kupakua video hiyo ya Facebook. Hakikisha link ni *public* na sahihi.');
      } catch (err) {
        await reply(`Hitilafu ya Facebook downloader: ${err.message}`);
      }
      break;
    }

    case 'ig':
    case 'igdl':
    case 'instagram':
    case 'insta': {
      const igUrl = String(args[0] || '').trim();
      if (!igUrl || !/^https?:\/\//i.test(igUrl)) {
        return reply(`Tumia: *${prefix}ig https://www.instagram.com/reel/...*`);
      }
      await reply('📥 Inapakua video ya Instagram...');
      try {
        const result = await resolveInstagramVideo(igUrl);
        if (result?.buffer) {
          await sock.sendMessage(
            from,
            { video: result.buffer, mimetype: 'video/mp4', caption: `📸 *${result.title || 'Instagram Video'}*` },
            { quoted: m }
          );
          break;
        }
        if (result?.videoUrl) {
          await sock.sendMessage(
            from,
            { video: { url: result.videoUrl }, mimetype: 'video/mp4', caption: `📸 *${result.title || 'Instagram Video'}*` },
            { quoted: m }
          );
          break;
        }
        await reply('Imeshindwa kupakua video ya Instagram. Hakikisha post/reel ni *public*.');
      } catch (err) {
        await reply(`Hitilafu ya Instagram: ${err.message}`);
      }
      break;
    }

    case 'twitter':
    case 'twitterdl':
    case 'tw':
    case 'x': {
      const twUrl = String(args[0] || '').trim();
      if (!twUrl || !/^https?:\/\//i.test(twUrl)) {
        return reply(`Tumia: *${prefix}twitter https://x.com/user/status/...*`);
      }
      await reply('📥 Inapakua video ya X / Twitter...');
      try {
        const result = await resolveTwitterVideo(twUrl);
        if (result?.buffer) {
          await sock.sendMessage(
            from,
            { video: result.buffer, mimetype: 'video/mp4', caption: `🐦 *${result.title || 'X Video'}*` },
            { quoted: m }
          );
          break;
        }
        if (result?.videoUrl) {
          await sock.sendMessage(
            from,
            { video: { url: result.videoUrl }, mimetype: 'video/mp4', caption: `🐦 *${result.title || 'X Video'}*` },
            { quoted: m }
          );
          break;
        }
        await reply('Imeshindwa kupata video kwenye post hiyo ya X/Twitter.');
      } catch (err) {
        await reply(`Hitilafu ya Twitter/X: ${err.message}`);
      }
      break;
    }

    case 'social':
    case 'socialdl':
    case 'dl': {
      const socialUrl = String(args[0] || '').trim();
      if (!socialUrl || !/^https?:\/\//i.test(socialUrl)) {
        return reply(`Tumia: *${prefix}social <link>* (Facebook, Instagram, TikTok, X/Twitter, YouTube)`);
      }
      await reply('📥 Inapakua video kutoka link yako...');
      try {
        const result = await resolveSocialVideo(socialUrl);
        if (result?.buffer) {
          await sock.sendMessage(
            from,
            { video: result.buffer, mimetype: 'video/mp4', caption: `🎬 *${result.title || 'Social Video'}*` },
            { quoted: m }
          );
          break;
        }
        if (result?.videoUrl) {
          await sock.sendMessage(
            from,
            { video: { url: result.videoUrl }, mimetype: 'video/mp4', caption: `🎬 *${result.title || 'Social Video'}*` },
            { quoted: m }
          );
          break;
        }
        await reply('Imeshindwa kupakua video. Hakikisha link ni public kutoka Facebook, Instagram, TikTok, X au YouTube.');
      } catch (err) {
        await reply(`Hitilafu ya downloader: ${err.message}`);
      }
      break;
    }

    case 'tiktok':
    case 'tt': {
      if (!args[0]) return reply(`Tumia: ${prefix}tt https://vm.tiktok.com/... au link ya tiktok.com`);
      const targetUrl = args[0].trim();
      try {
        await reply('📥 Inapakua video ya TikTok (bila watermark)...');
        const res = await resolveTikTokVideo(targetUrl);
        if (!res) {
          return reply('Imeshindwa kupata video ya TikTok. Hakikisha link ni public na sahihi.');
        }
        const caption = `🎬 *${res.title || 'TikTok Video'}*${res.author ? `\n@${res.author}` : ''}`;
        if (res.buffer) {
          await sock.sendMessage(
            from,
            {
              video: res.buffer,
              mimetype: 'video/mp4',
              caption,
            },
            { quoted: m }
          );
          break;
        }
        if (res.videoUrl) {
          await sock.sendMessage(
            from,
            {
              video: { url: res.videoUrl },
              mimetype: 'video/mp4',
              caption,
            },
            { quoted: m }
          );
          break;
        }
        await reply('Imeshindwa kupakua faili ya video ya TikTok sasa hivi. Jaribu tena.');
      } catch (err) {
        await reply('Hitilafu ya TikTok: ' + err.message);
      }
      break;
    }

    case 'walink': {
      if (!args[0]) return reply(`Tumia: ${prefix}walink 255712345678 Ujumbe wako`);
      try {
        const phone = config.normalizePhone(args[0]);
        const msg = args.slice(1).join(' ') || 'Habari!';
        if (!whatsapp.isValidPhoneNumber(phone)) {
          return reply('Namba sio sahihi. Tumia format: 255712345678');
        }
        await reply(whatsapp.generateLink(phone, msg));
      } catch (err) {
        await reply('Kosa: ' + err.message);
      }
      break;
    }

    case 'bangroup':
    case 'groupban': {
      if (!(await requireOwner())) return;
      const targetGroupJid = args[0]?.endsWith('@g.us') ? args[0].trim() : isGroup ? from : '';
      if (!targetGroupJid) {
        return reply(`Tumia ndani ya group au andika: ${prefix}bangroup 120363xxxx@g.us`);
      }
      const res = await banGroup(targetGroupJid);
      if (!res.ok) return reply(res.error);
      await reply(
        `🔒 *Group Imezuiwa (Internal Bot Ban)*\n` +
        `Target: \`${res.groupJid}\`\n` +
        `Hali: Watumiaji wa kawaida hawawezi kutumia amri za bot kwenye group hili.\n` +
        `Kuondoa: *${prefix}unbangroup ${res.groupJid}*`
      );
      break;
    }

    case 'unbangroup':
    case 'groupunban': {
      if (!(await requireOwner())) return;
      const targetGroupJid = args[0]?.endsWith('@g.us') ? args[0].trim() : isGroup ? from : '';
      if (!targetGroupJid) {
        return reply(`Tumia ndani ya group au andika: ${prefix}unbangroup 120363xxxx@g.us`);
      }
      const res = await unbanGroup(targetGroupJid);
      await reply(
        res.removed
          ? `✅ Group \`${res.groupJid}\` imefunguliwa. Sasa inaweza kutumia Tanza-MD tena.`
          : `Group \`${res.groupJid}\` haikuwa kwenye orodha ya zilizozuiwa.`
      );
      break;
    }

    case 'bannedgroups': {
      if (!(await requireOwner())) return;
      const list = await listBannedGroups();
      if (!list.length) return reply('Hakuna group lililozuiwa kwa sasa.');
      await reply(`*Groups Zilizozuiwa (${list.length}):*\n` + list.map((g, i) => `${i + 1}. \`${g}\``).join('\n'));
      break;
    }

    case 'groupjid':
    case 'gjid': {
      if (!isGroup) return reply('Amri hii inafanya kazi ndani ya group pekee.');
      const isOfficial = Boolean(globalSettings.officialGroupJid && from === globalSettings.officialGroupJid);
      if (isOfficial && !senderIsOwner) {
        return reply('🔒 Group hili ni rasmi — JID yake imelindwa na haiwezi kutolewa.');
      }
      await reply(`📌 *Group JID:*\n\`${from}\``);
      break;
    }

    case 'zipurl':
    case 'ziplink':
    case 'ziptourl':
    case 'tozip': {
      if (!downloadMediaBuffer) return reply('Mfumo wa kupakua mafaili hauko tayari.');
      const quotedMsg = m.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const targetDoc =
        quotedMsg?.documentMessage ||
        quotedMsg?.documentWithCaptionMessage?.message?.documentMessage ||
        m.message?.documentMessage ||
        m.message?.documentWithCaptionMessage?.message?.documentMessage;
      if (!targetDoc) {
        return reply(`Reply kwenye *file la .zip* kisha andika *${prefix}zipurl* kupata link ya kudownload.`);
      }
      const origName = String(targetDoc.fileName || '').trim();
      const mime = String(targetDoc.mimetype || '').toLowerCase();
      const looksZip =
        origName.toLowerCase().endsWith('.zip') ||
        mime.includes('zip') ||
        mime === 'application/x-zip-compressed';
      if (!looksZip) {
        return reply('⚠️ Amri hii ni ya mafaili ya *.zip* pekee.');
      }
      try {
        const zipBuf = await downloadMediaBuffer(targetDoc, 'document');
        if (zipBuf.length > 10 * 1024 * 1024) {
          return reply('⚠️ File la .zip ni kubwa mno (kiwango cha juu ni 10 MB).');
        }
        if (!isValidZipBuffer(zipBuf)) {
          return reply('⚠️ File hili halina muundo sahihi wa .zip.');
        }
        const filename = makeSafeZipFilename(origName);
        const dirPath = path.join(__dirname, 'public', 'zip', 'download');
        try {
          fs.mkdirSync(dirPath, { recursive: true });
          fs.writeFileSync(path.join(dirPath, filename), zipBuf);
        } catch {}
        await saveUploadedZip({
          filename,
          originalName: origName || filename,
          mimeType: 'application/zip',
          dataBase64: zipBuf.toString('base64'),
          sizeBytes: zipBuf.length,
          uploadedBy: getBareNumber(sender),
        });
        const base = String(globalSettings.deployedUrl || runtimeBaseUrl || config.deployedUrl || '').replace(/\/+$/, '');
        const fullUrl = base ? `${base}/zip/download/${filename}` : `/zip/download/${filename}`;
        const sizeLabel =
          zipBuf.length >= 1024 * 1024
            ? `${(zipBuf.length / (1024 * 1024)).toFixed(2)} MB`
            : `${Math.max(1, Math.round(zipBuf.length / 1024))} KB`;
        await reply(
          `📦 *Link ya ZIP Imetengenezwa!*\n` +
          `File: *${origName || filename}* (${sizeLabel})\n\n` +
          `⬇️ Download Link:\n${fullUrl}`
        );
      } catch (err) {
        await reply(`Imeshindwa kutengeneza link ya .zip: ${err.message}`);
      }
      break;
    }

    case 'tourl':
    case 'imgurl': {
      if (!downloadMediaBuffer) return reply('Mfumo wa kupakua picha hauko tayari.');
      const quotedMsg = m.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const targetDoc =
        quotedMsg?.documentMessage ||
        quotedMsg?.documentWithCaptionMessage?.message?.documentMessage ||
        m.message?.documentMessage ||
        m.message?.documentWithCaptionMessage?.message?.documentMessage;
      const targetImg = quotedMsg?.imageMessage || m.message?.imageMessage;
      if (!targetImg && targetDoc && String(targetDoc.fileName || '').toLowerCase().endsWith('.zip')) {
        try {
          const zipBuf = await downloadMediaBuffer(targetDoc, 'document');
          if (zipBuf.length > 10 * 1024 * 1024) return reply('⚠️ File la .zip ni kubwa mno (max 10 MB).');
          if (!isValidZipBuffer(zipBuf)) return reply('⚠️ File hili halina muundo sahihi wa .zip.');
          const origName = String(targetDoc.fileName || '').trim();
          const filename = makeSafeZipFilename(origName);
          const dirPath = path.join(__dirname, 'public', 'zip', 'download');
          try {
            fs.mkdirSync(dirPath, { recursive: true });
            fs.writeFileSync(path.join(dirPath, filename), zipBuf);
          } catch {}
          await saveUploadedZip({
            filename,
            originalName: origName || filename,
            mimeType: 'application/zip',
            dataBase64: zipBuf.toString('base64'),
            sizeBytes: zipBuf.length,
            uploadedBy: getBareNumber(sender),
          });
          const base = String(globalSettings.deployedUrl || runtimeBaseUrl || config.deployedUrl || '').replace(/\/+$/, '');
          const fullUrl = base ? `${base}/zip/download/${filename}` : `/zip/download/${filename}`;
          return reply(`📦 *Link ya ZIP Imetengenezwa!*\n${fullUrl}`);
        } catch (err) {
          return reply(`Imeshindwa kutengeneza link ya .zip: ${err.message}`);
        }
      }
      if (!targetImg) {
        return reply(`Reply kwenye picha (*${prefix}tourl*) au file la .zip (*${prefix}zipurl*) kupata link ya kudumu.`);
      }
      try {
        const imgBuf = await downloadMediaBuffer(targetImg, 'image');
        if (imgBuf.length > 5 * 1024 * 1024) {
          return reply('Picha ni kubwa mno (kiwango cha juu ni 5 MB).');
        }
        const rawMime = String(targetImg.mimetype || 'image/png').split(';')[0];
        const ext = rawMime.includes('jpeg') || rawMime.includes('jpg') ? 'jpg' : rawMime.includes('webp') ? 'webp' : 'png';
        const filename = makeTanzaniaImageFilename(ext);
        const dirPath = path.join(__dirname, 'public', 'image');
        try {
          fs.mkdirSync(dirPath, { recursive: true });
          fs.writeFileSync(path.join(dirPath, filename), imgBuf);
        } catch {}
        await saveUploadedImage({
          filename,
          mimeType: rawMime,
          dataBase64: imgBuf.toString('base64'),
          sizeBytes: imgBuf.length,
          uploadedBy: getBareNumber(sender),
        });
        const base = String(globalSettings.deployedUrl || runtimeBaseUrl || config.deployedUrl || '').replace(/\/+$/, '');
        const fullUrl = base ? `${base}/image/${filename}` : `/image/${filename}`;
        await reply(`✅ *Link ya Picha Imetengenezwa!*\n${fullUrl}`);
      } catch (err) {
        await reply(`Imeshindwa kutengeneza link ya picha: ${err.message}`);
      }
      break;
    }

    case 'setofficialgroup': {
      return reply(
        `🔒 Link ya group rasmi imefungwa ndani ya system na haiwezi kubadilishwa:\n${config.officialGroupInvite}`
      );
    }

    case 'autojoin': {
      if (!(await requireOwner())) return;
      if (args[0] === 'on' || args[0] === 'off') {
        const enabled = args[0] === 'on';
        await updateSetting('global', { autoJoinOfficialGroup: enabled });
        await reply(`Auto-Join Official Group ${enabled ? 'imewashwa ✅' : 'imezimwa ⏸️'}.`);
      } else {
        await reply(`Tumia: ${prefix}autojoin on|off`);
      }
      break;
    }

    case 'join': {
      if (!(await requireOwner())) return;
      const code = config.officialGroupInviteCode;
      try {
        const joinedJid = await sock.groupAcceptInvite(code);
        if (joinedJid) {
          await updateSetting('global', {
            officialGroupInvite: `https://chat.whatsapp.com/${code}`,
            officialGroupJid: joinedJid,
          });
        }
        await reply(`✅ Tanza-MD imejiunga na group rasmi!\nJID: \`${joinedJid || 'OK'}\``);
      } catch (err) {
        await reply(`Imeshindwa kujiunga na group: ${err.message}`);
      }
      break;
    }

    case 'autochannelreact':
    case 'setreactchannel': {
      if (args[0] === 'on' || args[0] === 'off') {
        if (!(await requireOwner())) return;
        const enabled = args[0] === 'on';
        await updateSetting('global', { autoReactOfficialGroup: enabled });
        const fresh = await getSetting('global');
        return reply(buildOfficialReactCard(fresh, prefix));
      }
      if (args[0] && args[0].endsWith('@g.us')) {
        if (!(await requireOwner())) return;
        const jid = args[0].trim();
        await updateSetting('global', { officialGroupJid: jid, autoReactOfficialGroup: true });
        const fresh = await getSetting('global');
        return reply(buildOfficialReactCard(fresh, prefix));
      }
      if (args[0] && extractInviteCode(args[0])) {
        return reply(
          `🔒 Link ya group rasmi imefungwa ndani ya system na haiwezi kubadilishwa:\n${config.officialGroupInvite}`
        );
      }
      await reply(buildOfficialReactCard(globalSettings, prefix));
      break;
    }

    case 'welcome': {
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'on' || sub === 'off') {
        if (!(await requireOwner())) return;
        const enabled = sub === 'on';
        await updateSetting('global', { welcomeEnabled: enabled });
        return reply(`Welcome card ${enabled ? 'imewashwa ✅' : 'imezimwa ⏸️'}.`);
      }
      if (sub === 'test') {
        let groupName = config.botName;
        if (isGroup) {
          try {
            const meta = await sock.groupMetadata(from);
            groupName = meta.subject || groupName;
          } catch {}
        }
        const userNum = getBareNumber(sender);
        const text = buildWelcomeMessage(userNum, groupName, globalSettings);
        await sock.sendMessage(from, { text, mentions: [sender] }, { quoted: m }).catch(() => reply(text));
        return;
      }
      await reply(
        `Welcome card sasa ipo *${globalSettings.welcomeEnabled !== false ? 'ON' : 'OFF'}*.\n` +
        `Tumia: ${prefix}welcome on | off | test`
      );
      break;
    }

    case 'coins':
    case 'balance':
    case 'mycoins': {
      const bal = await getUserCoins(sender);
      const pkgLines = COIN_PACKAGES.map((p) => `┆ ${p.label}`).join('\n');
      await reply(
        `╭───────────────────────────╮\n` +
        `│  🪙 *SALIO LA COIN*\n` +
        `╰───────────────────────────╯\n\n` +
        `Salio lako: *${bal} coins*\n` +
        (senderIsOwner ? `_Hali: Mmiliki (unlimited)_\n` : '') +
        `\n*Vifurushi vya kununua:*\n${pkgLines}\n\n` +
        `Andika: *${prefix}getcoin 255712345678 1000*\n` +
        `Au Uganda: *${prefix}getcoin 256771234567 1000*`
      );
      break;
    }

    case 'getcoin':
    case 'buycoin':
    case 'topup': {
      const rawPhone = args[0] || '';
      const rawAmount = args[1] || '';
      if (!rawPhone || !rawAmount) {
        const bal = await getUserCoins(sender);
        return reply(buildCoinPromptText(prefix, bal));
      }

      const phoneCheck = normalizeMobileMoneyPhone(rawPhone);
      if (!phoneCheck.ok) {
        return reply(phoneCheck.error);
      }

      const pkg = resolveCoinPackage(rawAmount);
      if (!pkg) {
        return reply(
          `Kiasi *${rawAmount}* hakipo kwenye vifurushi vyetu.\nChagua kiasi sahihi:\n` +
          `┆ *500* ➜ *10 coins*\n` +
          `┆ *1000* ➜ *100 coins* (Video, Picha & Voice)\n` +
          `┆ *2500* ➜ *1,000 coins* (OFA 🔥)\n\n` +
          `Mfano: *${prefix}getcoin ${phoneCheck.phone} 1000*`
        );
      }

      const ablinerState = getAblinerConfigStatus();
      if (!ablinerState.configured) {
        return reply(
          `Mfumo wa malipo (Abliner) haujaunganishwa bado.\n` +
          `Mmiliki aweke \`ABLINER_API_KEY\` na \`ABLINER_WEBHOOK_SECRET\` kwenye Environment Variables za server.`
        );
      }

      const ref = `tanza-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const baseUrl = String(globalSettings.deployedUrl || runtimeBaseUrl || config.deployedUrl || '').replace(/\/+$/, '');
      const callbackUrl = /^https:\/\//i.test(baseUrl) ? `${baseUrl}/api/abliner/webhook` : '';

      await reply(`⏳ Inatuma ombi la malipo *${phoneCheck.currency} ${pkg.amount}* kwenda *${phoneCheck.phone}* (${pkg.coins} coins)...`);

      const deposit = await createMobileMoneyDeposit({
        phone: phoneCheck.phone,
        currency: phoneCheck.currency,
        amount: pkg.amount,
        reference: ref,
        callbackUrl,
      });

      if (!deposit.ok) {
        return reply(`❌ Imeshindwa kuanzisha malipo: ${deposit.error}`);
      }

      await createPaymentOrder({
        id: ref,
        ablinerId: deposit.id,
        userJid: sender,
        replyJid: targetFallbackJid || from,
        phone: phoneCheck.phone,
        currency: phoneCheck.currency,
        amount: pkg.amount,
        coins: pkg.coins,
      });

      await reply(
        `📲 *Ombi la malipo limetumwa!*\n` +
        `Namba: *${phoneCheck.phone}* (${phoneCheck.country})\n` +
        `Kiasi: *${phoneCheck.currency} ${pkg.amount}*\n` +
        `Coins: *${pkg.coins}*\n` +
        `Ref: \`${deposit.id}\`\n\n` +
        `Thibitisha PIN kwenye simu yako sasa. Nakagua malipo yako kiotomatiki...`
      );

      // Background poll up to 18 checks (~3 minutes) in case webhook arrives late or isn't reachable
      const pollOrder = async () => {
        const maxChecks = 18;
        for (let attempt = 1; attempt <= maxChecks; attempt++) {
          await new Promise((r) => setTimeout(r, 10000));
          const current = await getPaymentOrder(ref);
          if (!current || current.credited || current.status === 'failed') return;

          const statusRes = await checkTransactionStatus(current.ablinerId || ref);
          if (!statusRes.ok) continue;

          if (statusRes.isCompleted) {
            const credited = await markOrderCompletedAndCredit(ref);
            if (credited.ok && !credited.alreadyCredited) {
              const target = current.replyJid || from;
              const congrats =
                `🎉 *Hongera!* Malipo yako ya *${current.currency} ${current.amount}* yamekamilika!\n` +
                `Umenunua *${current.coins} coins*.\n` +
                `Salio jipya: *${credited.newBalance} coins*\n` +
                `Sasa unaweza kuendelea kutumia bot yako!`;
              await sock.sendMessage(target, { text: congrats }).catch(() => {});
            }
            return;
          }

          if (statusRes.isFailed) {
            await markOrderFailed(ref, `Status: ${statusRes.status}`);
            const target = current.replyJid || from;
            await sock.sendMessage(target, {
              text: `❌ Malipo yako ya *${current.currency} ${current.amount}* hayakukamilika (${statusRes.status}). Jaribu tena kwa *${prefix}getcoin ${current.phone} ${current.amount}*.`,
            }).catch(() => {});
            return;
          }
        }
      };

      pollOrder().catch((err) => console.warn('Abliner poll error:', err.message));
      break;
    }

    case 'mpira':
    case 'livescore':
    case 'scores':
    case 'matokeo':
    case 'soka': {
      const countryArg = args.join(' ');
      const output = await getFootballScores(countryArg, prefix);
      await reply(output);
      break;
    }

    case 'qrcode': {
      const connectUrl = getPublicConnectUrl(globalSettings, runtimeBaseUrl);
      await reply(
        connectUrl
          ? `Fungua link hii kuunganisha WhatsApp yako na Tanza-MD (QR au Pairing Code):\n${connectUrl}`
          : 'Fungua ukurasa wa `/connect` kwenye site ya Tanza-MD kuunganisha WhatsApp yako (QR au Pairing Code).'
      );
      break;
    }

    default:
      break;
  }
  });
}

module.exports = {
  handleCommand,
  buildMenuText,
  getMenuImagePayload,
  getPublicConnectUrl,
  extractInviteCode,
  normalizeOfficialGroupUrl,
  buildWelcomeMessage,
  buildOfficialReactCard,
  MENU_CATEGORIES,
};
