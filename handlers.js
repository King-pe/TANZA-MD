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
  getUserCoins,
  addUserCoins,
  deductUserCoin,
  createPaymentOrder,
  getPaymentOrder,
  markOrderCompletedAndCredit,
  markOrderFailed,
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
  getBareNumber,
  toJid,
  getBotJid,
  isOwner,
  isGroupAdmin,
  approveAndRestoreAdmin,
  liftGroupLockdown,
} = require('./lib/protection');
const {
  askTextAI,
  askPowerfulAI,
  textToVoice,
  generateVectorImage,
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
  try {
    const month = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Dar_es_Salaam',
      month: 'long',
    }).format(new Date());
    return `Happy ${month}! Wishing you peace & success.`;
  } catch {
    return 'Karibu kwenye Tanza-MD!';
  }
}

const MENU_CATEGORIES = [
  {
    key: 'general',
    icon: '🌐',
    label: 'GENERAL',
    commands: ['botstatus', 'coins', 'getcoin', 'help', 'menu', 'ping', 'private', 'public', 'qrcode', 'translate', 'walink'],
  },
  {
    key: 'ai',
    icon: '🤖',
    label: 'AI & CHAT',
    commands: ['ai', 'aigroup', 'code', 'image', 'pair', 'paired', 'powerful', 'shield', 'shieldlog', 'tanza', 'unpair', 'voice'],
  },
  {
    key: 'media',
    icon: '📥',
    label: 'DOWNLOADERS & MEDIA',
    commands: ['play', 'song', 'tiktok', 'tt'],
  },
  {
    key: 'group',
    icon: '👥',
    label: 'GROUP',
    commands: ['add', 'close', 'demote', 'groupdesc', 'groupinfo', 'groupname', 'kick', 'link', 'open', 'promote', 'resetlink', 'tagall', 'welcome'],
  },
  {
    key: 'protection',
    icon: '🛡️',
    label: 'PROTECTION',
    commands: ['antiguard', 'apologies', 'approve', 'autorejoin', 'ban', 'bangroup', 'banned', 'bannedgroups', 'lockdown', 'unban', 'unbangroup'],
  },
  {
    key: 'settings',
    icon: '⚙️',
    label: 'SETTINGS',
    commands: ['addcoins', 'autochannelreact', 'autojoin', 'join', 'react', 'setofficialgroup', 'setowner', 'setreactchannel', 'setstatusreply', 'statuscomment', 'statusview'],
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
  const inviteUrl = normalizeOfficialGroupUrl(globalSettings.officialGroupInvite || '');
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
  const inviteUrl = normalizeOfficialGroupUrl(globalSettings.officialGroupInvite || '');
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

async function handleCommand(sock, m, body, prefix = '.', runtimeBaseUrl = '') {
  const from = m.key.remoteJid;
  const isGroup = from.endsWith('@g.us');
  const sender = m.key.fromMe ? getBotJid(sock) : (m.key.participant || from);
  const args = body.trim().split(/\s+/).slice(1);
  const command = body.slice(prefix.length).trim().split(/\s+/).shift().toLowerCase();

  const globalSettings = await getSetting('global');
  const senderIsOwner = Boolean(m.key.fromMe) || isOwner(sender, sock, globalSettings);
  const senderIsPaired = senderIsOwner || (await isPairedAiUser(sender));

  const targetFallbackJid = m.key.fromMe && from.endsWith('@lid') ? getBotJid(sock) : '';

  const reply = async (text) => {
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
    }
  };

  // Commands allowed for paired AI users even when bot is in Private Mode
  const pairedAllowedCommands = ['menu', 'help', 'ping', 'coins', 'balance', 'mycoins', 'getcoin', 'buycoin', 'topup', 'ai', 'tanza', 'powerful', 'voice', 'translate', 'code', 'image'];
  const coinAlwaysAllowed = ['menu', 'help', 'coins', 'balance', 'mycoins', 'getcoin', 'buycoin', 'topup'];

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

  const requireAiCoin = async () => {
    if (senderIsOwner) return true;
    const balance = await getUserCoins(sender);
    if (balance <= 0) {
      await reply(buildCoinPromptText(prefix, balance));
      return false;
    }
    return true;
  };

  const spendAiCoin = async () => {
    if (senderIsOwner) return null;
    const result = await deductUserCoin(sender, 1);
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
      await reply(`Tanza-MD ipo LIVE (${Date.now() - t0} ms)\nMode: ${globalSettings.mode.toUpperCase()}`);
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
    case 'ai':
    case 'tanza': {
      if (!args.length) return reply(`Tumia: ${prefix}ai swali lako`);
      if (!(await requireAiCoin())) return;
      await reply('Tanza-AI inafikiria...');
      const res = await askTextAI(args.join(' '));
      if (!res.ok) return reply(`Hitilafu ya Tanza-AI: ${res.error}`);
      const answer = res.data?.response || JSON.stringify(res.data);
      const remaining = await spendAiCoin();
      await reply(answer + (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : ''));
      break;
    }

    case 'powerful': {
      if (!args.length) return reply(`Tumia: ${prefix}powerful swali lako la kina`);
      if (!(await requireAiCoin())) return;
      await reply('Tanza-AI Powerful inachambua...');
      const res = await askPowerfulAI(args.join(' '));
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin();
      await reply(
        (res.data?.response || JSON.stringify(res.data)) +
          (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
      );
      break;
    }

    case 'voice': {
      if (!args.length) return reply(`Tumia: ${prefix}voice maandishi ya kubadili kuwa sauti`);
      if (!(await requireAiCoin())) return;
      await reply('Inatengeneza sauti...');
      const res = await textToVoice(args.join(' '), 'sw-TZ', 'Kore');
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const b64 = res.data?.audio_base64;
      if (!b64) return reply('Hakuna audio iliyorudishwa na Tanza-AI.');
      const audioBuffer = Buffer.from(b64, 'base64');
      await sock.sendMessage(
        from,
        { audio: audioBuffer, mimetype: res.data?.mime_type || 'audio/wav', ptt: false },
        { quoted: m }
      );
      await spendAiCoin();
      break;
    }

    case 'translate': {
      const targetLang = args[0];
      const textToTranslate = args.slice(1).join(' ');
      if (!targetLang || !textToTranslate) {
        return reply(`Tumia: ${prefix}translate en Habari yako Tanzania`);
      }
      if (!(await requireAiCoin())) return;
      const res = await translateText(textToTranslate, targetLang, 'auto');
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin();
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
      if (!(await requireAiCoin())) return;
      const res = await generateCode(prompt, lang);
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin();
      await reply(
        `*Code (${res.data?.language || lang})*\n\`\`\`${lang}\n${res.data?.code || ''}\n\`\`\`\n${res.data?.explanation || ''}` +
          (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
      );
      break;
    }

    case 'image': {
      if (!args.length) return reply(`Tumia: ${prefix}image Kilimanjaro at sunrise`);
      if (!(await requireAiCoin())) return;
      const res = await generateVectorImage(args.join(' '));
      if (!res.ok) return reply(`Hitilafu: ${res.error}`);
      const remaining = await spendAiCoin();
      await reply(
        `*Tanza-AI Vector Blueprint*\n${res.data?.refined_prompt || ''}\n\nMode: ${res.data?.mode || 'vector_blueprint'}` +
          (remaining !== null ? `\n\n_Coins zilizobaki: ${remaining}_` : '')
      );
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
      if (!(await requireOwner())) return;
      if (args[0] === 'on' || args[0] === 'off') {
        await updateSetting('global', { statusview: args[0] === 'on' });
        await reply(`Status Auto-View ${args[0] === 'on' ? 'imewashwa' : 'imezimwa'}.`);
      } else {
        await reply(`Tumia: ${prefix}statusview on|off`);
      }
      break;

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

    // --- Media Downloaders ---
    case 'play':
    case 'song': {
      if (!args.length) return reply(`Tumia: ${prefix}play jina la wimbo`);
      try {
        await reply('Inatafuta wimbo...');
        const search = await yts(args.join(' '));
        const video = search.videos[0];
        if (!video) return reply('Wimbo haukupatikana.');

        await reply(`Inapakua: *${video.title}* (${video.timestamp})`);
        const stream = ytdl(video.url, { filter: 'audioonly', quality: 'lowestaudio' });
        const filePath = path.join(os.tmpdir(), `tanza-md-${Date.now()}.mp3`);
        const writeStream = fs.createWriteStream(filePath);

        stream.on('error', async (err) => {
          writeStream.destroy();
          try { fs.unlinkSync(filePath); } catch {}
          await reply('Hitilafu wakati wa kupakua: ' + err.message);
        });

        stream.pipe(writeStream);
        writeStream.on('finish', async () => {
          try {
            const buffer = fs.readFileSync(filePath);
            await sock.sendMessage(
              from,
              { audio: buffer, mimetype: 'audio/mp4', ptt: false },
              { quoted: m }
            );
          } finally {
            try { fs.unlinkSync(filePath); } catch {}
          }
        });
      } catch (err) {
        await reply('Hitilafu: ' + err.message);
      }
      break;
    }

    case 'tiktok':
    case 'tt': {
      if (!args[0]) return reply(`Tumia: ${prefix}tiktok https://vm.tiktok.com/...`);
      try {
        await reply('Inapakua video...');
        const data = await Tiktok(args[0]);
        if (data.status !== 'success') return reply('Imeshindwa kupata video. Hakikisha link ni public.');
        await sock.sendMessage(
          from,
          {
            video: { url: data.result.nowatermark || data.result.watermark },
            caption: `${data.result.description || 'TikTok Video'}\n${data.result.author?.nickname || ''}`,
          },
          { quoted: m }
        );
      } catch (err) {
        await reply('Hitilafu: ' + err.message);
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

    case 'setofficialgroup': {
      if (!(await requireOwner())) return;
      const raw = args[0] || '';
      const inviteUrl = normalizeOfficialGroupUrl(raw);
      if (!inviteUrl) {
        return reply(`Weka link sahihi ya group la WhatsApp:\n${prefix}setofficialgroup https://chat.whatsapp.com/XXXX`);
      }
      await updateSetting('global', { officialGroupInvite: inviteUrl, officialGroupJid: '' });
      await reply(
        `✅ *Group Rasmi Limehifadhiwa!*\n` +
        `Link: ${inviteUrl}\n` +
        `Bot itajiunga kiotomatiki inapounganishwa na kutoa react kwenye group hili pekee.\n` +
        `Andika *${prefix}join* kujiunga sasa hivi.`
      );
      break;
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
      const rawInvite = args[0] || globalSettings.officialGroupInvite || '';
      const code = extractInviteCode(rawInvite);
      if (!code) {
        return reply(`Weka invite link kwanza: ${prefix}setofficialgroup https://chat.whatsapp.com/XXXX`);
      }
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
        if (!(await requireOwner())) return;
        const inviteUrl = normalizeOfficialGroupUrl(args[0]);
        await updateSetting('global', { officialGroupInvite: inviteUrl, autoReactOfficialGroup: true });
        const fresh = await getSetting('global');
        return reply(buildOfficialReactCard(fresh, prefix));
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
        `Andika: *${prefix}getcoin 255712345678 500*\n` +
        `Au Uganda: *${prefix}getcoin 256771234567 500*`
      );
      break;
    }

    case 'addcoins': {
      if (!(await requireOwner())) return;
      const mentioned = m.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const targetJid = mentioned || toJid(args[0]);
      const rawAmt = mentioned ? args[1] || args[0] : args[1];
      const qty = Math.floor(Number(rawAmt));
      if (!targetJid || !Number.isFinite(qty) || qty <= 0) {
        return reply(`Tumia: ${prefix}addcoins @user 50\nau ${prefix}addcoins 255712345678 50`);
      }
      const next = await addUserCoins(targetJid, qty);
      await reply(`✅ @${getBareNumber(targetJid)} ameongezewa *${qty} coins*.\nSalio jipya: *${next} coins*`);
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
          `┆ *1000* ➜ *20 coins*\n` +
          `┆ *2500* ➜ *1,000 coins* (OFA 🔥)\n\n` +
          `Mfano: *${prefix}getcoin ${phoneCheck.phone} 500*`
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
