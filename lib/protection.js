const config = require('../config');
const {
  getSetting,
  getUser,
  updateUser,
  getGroupGuard,
  updateGroupGuard,
} = require('../database/db');

const APOLOGY_PATTERNS = [
  /\bsamahani\b/i,
  /\bnaomba\s+msamaha\b/i,
  /\bnisamehe\b/i,
  /\bmsamaha\b/i,
  /\bsorry\b/i,
  /\bapolog(y|ize|ies)\b/i,
  /\bforgive\s+me\b/i,
  /\bi\s+am\s+sorry\b/i,
];

const LINK_PATTERN = /(https?:\/\/[^\s]+|chat\.whatsapp\.com\/[A-Za-z0-9]+|t\.me\/[A-Za-z0-9_]+)/i;

function getBareNumber(jid) {
  if (!jid) return '';
  return String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

function toJid(phoneOrJid) {
  if (!phoneOrJid) return '';
  if (String(phoneOrJid).includes('@')) return String(phoneOrJid);
  const clean = config.normalizePhone(phoneOrJid);
  return clean ? `${clean}@s.whatsapp.net` : '';
}

function getBotJid(sock) {
  if (!sock?.user?.id) return '';
  return `${getBareNumber(sock.user.id)}@s.whatsapp.net`;
}

function isOwner(jid, sock, globalSettings = {}) {
  const senderNum = getBareNumber(jid);
  if (!senderNum) return false;
  const botNum = getBareNumber(sock?.user?.id || '');
  if (botNum && senderNum === botNum) return true;
  const botLid = getBareNumber(sock?.user?.lid || '');
  if (botLid && senderNum === botLid) return true;
  const configuredOwner = config.normalizePhone(globalSettings.ownerNumber || config.ownerNumber || '');
  if (configuredOwner && senderNum === configuredOwner) return true;
  return false;
}

async function isGroupAdmin(sock, groupJid, userJid) {
  try {
    const metadata = await sock.groupMetadata(groupJid);
    const targetNum = getBareNumber(userJid);
    const found = metadata.participants.find(
      (p) => getBareNumber(p.id) === targetNum || (p.lid && getBareNumber(p.lid) === targetNum)
    );
    return Boolean(found && (found.admin === 'admin' || found.admin === 'superadmin'));
  } catch {
    return false;
  }
}

async function cacheGroupInvite(sock, groupJid) {
  try {
    const metadata = await sock.groupMetadata(groupJid);
    let inviteCode = '';
    try {
      inviteCode = await sock.groupInviteCode(groupJid);
    } catch {
      // Bot might not be admin yet; still save subject
    }
    updateGroupGuard(groupJid, (guard) => ({
      ...guard,
      subject: metadata.subject || guard.subject,
      inviteCode: inviteCode || guard.inviteCode,
    }));
    return inviteCode;
  } catch {
    return '';
  }
}

function checkMessageViolation(text, globalSettings = {}, groupSettings = {}) {
  if (!text || !globalSettings.ruleModerationEnabled) {
    return { violated: false };
  }

  const lower = text.toLowerCase();

  // Check banned words
  const words = Array.isArray(globalSettings.bannedWords) ? globalSettings.bannedWords : [];
  for (const rawWord of words) {
    const word = String(rawWord || '').trim().toLowerCase();
    if (!word) continue;
    if (lower.includes(word)) {
      return {
        violated: true,
        type: 'prohibited_content',
        reason: `Ujumbe una neno lililokatazwa ("${word}")`,
        severity: 'high',
      };
    }
  }

  // Check external group invite / spam links
  if (globalSettings.blockLinks && groupSettings.antilink !== false) {
    if (LINK_PATTERN.test(text)) {
      return {
        violated: true,
        type: 'unauthorized_link',
        reason: 'Kutuma link bila ruhusa kwenye group',
        severity: 'medium',
      };
    }
  }

  return { violated: false };
}

async function handleRuleViolation(sock, m, groupJid, senderJid, violation) {
  const globalSettings = await getSetting('global');
  const user = await getUser(senderJid);
  const warnings = (user.warnings || 0) + 1;
  const limit = Math.max(1, Number(globalSettings.warningLimit) || 2);
  const senderNum = getBareNumber(senderJid);

  // Attempt to delete the offending message if bot is admin
  try {
    const botIsAdmin = await isGroupAdmin(sock, groupJid, getBotJid(sock));
    if (botIsAdmin) {
      await sock.sendMessage(groupJid, { delete: m.key });
    }
  } catch {
    // Ignore delete failures if permission missing
  }

  updateGroupGuard(groupJid, (guard) => ({
    ...guard,
    violationLogs: [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        jid: senderJid,
        phone: senderNum,
        type: violation.type,
        reason: violation.reason,
        warnings,
        action: warnings >= limit ? 'banned_and_removed' : 'warned',
        timestamp: new Date().toISOString(),
      },
      ...guard.violationLogs.slice(0, 49),
    ],
  }));

  if (warnings >= limit) {
    await updateUser(senderJid, {
      warnings,
      banned: true,
      banReason: violation.reason,
      bannedAt: new Date(),
    });

    const botIsAdmin = await isGroupAdmin(sock, groupJid, getBotJid(sock));
    if (botIsAdmin) {
      try {
        await sock.groupParticipantsUpdate(groupJid, [senderJid], 'remove');
      } catch {
        // Might fail if sender is superadmin
      }
    }

    await sock.sendMessage(groupJid, {
      text:
        `🚫 *TANZA-MD PROTECTION*\n\n` +
        `Akaunti ya @${senderNum} imefungiwa kwa kuvunja sheria za group.\n` +
        `Sababu: ${violation.reason}\n` +
        `Maonyo: ${warnings}/${limit}\n\n` +
        `Kuondolewa kizuizi, tuma ombi la msamaha (*samahani*) au wasiliana na mmiliki wa bot.`,
      mentions: [senderJid],
    });
    return { banned: true, warnings };
  }

  await updateUser(senderJid, { warnings });
  await sock.sendMessage(groupJid, {
    text:
      `⚠️ *ONYO LA TANZA-MD (${warnings}/${limit})*\n\n` +
      `@${senderNum}, tafadhali fuata sheria za group.\n` +
      `Sababu: ${violation.reason}\n` +
      `Ukivunja sheria tena, akaunti yako itafungiwa na utatolewa kwenye group.`,
    mentions: [senderJid],
  });
  return { banned: false, warnings };
}

async function handleGroupDefenseUpdate(sock, update) {
  const { id: groupJid, participants = [], action, author } = update;
  if (!groupJid || !groupJid.endsWith('@g.us')) return;

  const globalSettings = await getSetting('global');
  const botJid = getBotJid(sock);
  const botNum = getBareNumber(botJid);
  if (!botNum) return;

  // Keep cached invite link fresh whenever participants change
  if (action === 'add' || action === 'promote') {
    const botIncluded = participants.some((p) => getBareNumber(p) === botNum);
    if (botIncluded) {
      await cacheGroupInvite(sock, groupJid);
      return;
    }
  }

  if (action !== 'remove' && action !== 'demote') return;

  const targetsBot = participants.some((p) => getBareNumber(p) === botNum);
  if (!targetsBot) return;

  // Ignore if owner intentionally removed/demoted the bot or protection is disabled
  if (!globalSettings.antiKickEnabled || globalSettings.allowOwnerBypassProtection) return;
  if (author && isOwner(author, sock, globalSettings)) return;

  const actorNum = getBareNumber(author || '');
  const guard = getGroupGuard(groupJid);

  console.log(`🛡️ Anti-Kick triggered in ${groupJid} by ${actorNum || 'unknown'} (${action})`);

  // Step 1: If bot was removed and auto-rejoin is enabled, try rejoining using cached invite code
  if (action === 'remove' && globalSettings.autoRejoinEnabled && guard.inviteCode) {
    try {
      await sock.groupAcceptInvite(guard.inviteCode);
      console.log(`✅ Rejoined group ${groupJid} via cached invite code`);
    } catch (err) {
      console.warn(`Could not auto-rejoin ${groupJid}:`, err.message);
    }
  }

  // Step 2: Check if bot still has admin permissions in the group
  let metadata = null;
  let botIsAdmin = false;
  try {
    metadata = await sock.groupMetadata(groupJid);
    const botParticipant = metadata.participants.find((p) => getBareNumber(p.id) === botNum);
    botIsAdmin = Boolean(botParticipant && (botParticipant.admin === 'admin' || botParticipant.admin === 'superadmin'));
  } catch {
    // Bot no longer has metadata access
  }

  const newlySuspended = [];
  const reason =
    action === 'remove'
      ? 'Alijaribu kumtoa Tanza-MD kwenye group bila ruhusa ya mmiliki'
      : 'Alijaribu kumshusha admin Tanza-MD bila ruhusa ya mmiliki';

  if (author && !isOwner(author, sock, globalSettings)) {
    newlySuspended.push({
      jid: author,
      phone: actorNum,
      role: 'offender',
      reason,
      removedAt: new Date().toISOString(),
      apologized: false,
      apologyText: '',
      apologyAt: null,
      restored: false,
    });
  }

  // Step 3: Remove offending admin & activate Lockdown Mode if enabled
  if (botIsAdmin && metadata) {
    if (author && getBareNumber(author) !== botNum && !isOwner(author, sock, globalSettings)) {
      try {
        await sock.groupParticipantsUpdate(groupJid, [author], 'remove');
      } catch (err) {
        console.warn('Failed to remove offending admin:', err.message);
      }
    }

    if (globalSettings.antiRogueAdminEnabled) {
      // Lock group to admins only
      try {
        await sock.groupSettingUpdate(groupJid, 'announcement');
      } catch (err) {
        console.warn('Failed to lock group:', err.message);
      }

      // Demote/remove other non-owner admins until they apologize
      const otherAdmins = metadata.participants.filter(
        (p) =>
          (p.admin === 'admin' || p.admin === 'superadmin') &&
          getBareNumber(p.id) !== botNum &&
          getBareNumber(p.id) !== actorNum &&
          !isOwner(p.id, sock, globalSettings)
      );

      for (const admin of otherAdmins) {
        try {
          await sock.groupParticipantsUpdate(groupJid, [admin.id], 'remove');
          newlySuspended.push({
            jid: admin.id,
            phone: getBareNumber(admin.id),
            role: 'admin_lockdown',
            reason: 'Uongozi umesimamishwa kwa lockdown ya Anti-Kick mpaka aombe msamaha',
            removedAt: new Date().toISOString(),
            apologized: false,
            apologyText: '',
            apologyAt: null,
            restored: false,
          });
        } catch (err) {
          console.warn(`Could not remove admin ${admin.id}:`, err.message);
        }
      }
    }
  }

  updateGroupGuard(groupJid, (prev) => {
    const existingPhones = new Set(prev.suspendedAdmins.filter((a) => !a.restored).map((a) => a.phone));
    const filteredNew = newlySuspended.filter((a) => !existingPhones.has(a.phone));
    return {
      ...prev,
      subject: metadata?.subject || prev.subject,
      lockdownActive: true,
      lockdownReason: reason,
      lockdownAt: new Date().toISOString(),
      suspendedAdmins: [...filteredNew, ...prev.suspendedAdmins].slice(0, 100),
    };
  });

  // Notify group if still connected there
  try {
    await sock.sendMessage(groupJid, {
      text:
        `🛡️ *TANZA-MD LOCKDOWN IMEWASHWA*\n\n` +
        `Jaribio la kumwondoa/kumshusha Tanza-MD limegunduliwa.\n` +
        (actorNum ? `Aliyehusika: @${actorNum}\n` : '') +
        `Hali: Group limefungwa na maadmin waliosimamishwa watahitaji kuomba msamaha (*samahani*) na kuidhinishwa na mmiliki ili kurudishwa.`,
      mentions: author ? [author] : [],
    });
  } catch {
    // Ignore if bot is outside group
  }
}

function isApologyText(text) {
  if (!text) return false;
  return APOLOGY_PATTERNS.some((pattern) => pattern.test(text));
}

async function handleApologyMessage(sock, senderJid, text) {
  if (!isApologyText(text)) return { matched: false };

  const senderNum = getBareNumber(senderJid);
  const { listGroupGuards } = require('../database/db');
  let recorded = false;

  // Check suspended admin lists across all groups
  for (const guard of listGroupGuards()) {
    const idx = guard.suspendedAdmins.findIndex((a) => a.phone === senderNum && !a.restored);
    if (idx !== -1) {
      updateGroupGuard(guard.id, (prev) => {
        const nextAdmins = [...prev.suspendedAdmins];
        nextAdmins[idx] = {
          ...nextAdmins[idx],
          apologized: true,
          apologyText: text.slice(0, 300),
          apologyAt: new Date().toISOString(),
        };
        return { ...prev, suspendedAdmins: nextAdmins };
      });
      recorded = true;
    }
  }

  // Also check if user is banned for rule violations
  const user = await getUser(senderJid);
  if (user.banned) {
    recorded = true;
    await updateUser(senderJid, {
      apologyPending: true,
      apologyText: text.slice(0, 300),
      apologyAt: new Date(),
    });
  }

  if (recorded && sock) {
    try {
      await sock.sendMessage(senderJid, {
        text:
          `🕊️ *Ombi Lako la Msamaha Limepokelewa*\n\n` +
          `Tanza-MD imehifadhi msamaha wako. Mmiliki wa bot atakagua na kukuruhusu kurudi kwenye group au uongozi ukishaidhinishwa.`,
      });
    } catch {
      // Ignore send errors
    }
  }

  return { matched: recorded };
}

async function approveAndRestoreAdmin(sock, groupJid, phoneOrJid) {
  const targetJid = toJid(phoneOrJid);
  const targetNum = getBareNumber(targetJid);
  if (!targetJid || !targetNum) {
    return { ok: false, error: 'Namba sio sahihi.' };
  }

  // Clear ban flag on user account
  await updateUser(targetJid, {
    banned: false,
    warnings: 0,
    banReason: '',
    bannedAt: null,
    apologyPending: false,
  });

  // Restore in group guard state
  let groupRestored = false;
  if (groupJid && groupJid.endsWith('@g.us')) {
    updateGroupGuard(groupJid, (prev) => ({
      ...prev,
      suspendedAdmins: prev.suspendedAdmins.map((a) =>
        a.phone === targetNum ? { ...a, restored: true, restoredAt: new Date().toISOString() } : a
      ),
    }));

    if (sock?.user) {
      try {
        await sock.groupParticipantsUpdate(groupJid, [targetJid], 'add');
      } catch {
        // User may already be in group or have privacy restrictions
      }
      try {
        await sock.groupParticipantsUpdate(groupJid, [targetJid], 'promote');
        groupRestored = true;
      } catch {
        // Bot may not be admin yet
      }
    }
  }

  return {
    ok: true,
    phone: targetNum,
    groupJid: groupJid || null,
    promotedOnWhatsApp: groupRestored,
  };
}

function liftGroupLockdown(sock, groupJid) {
  updateGroupGuard(groupJid, (prev) => ({
    ...prev,
    lockdownActive: false,
    lockdownReason: '',
  }));

  if (sock?.user && groupJid?.endsWith('@g.us')) {
    sock.groupSettingUpdate(groupJid, 'not_announcement').catch(() => {});
  }
}

module.exports = {
  getBareNumber,
  toJid,
  getBotJid,
  isOwner,
  isGroupAdmin,
  cacheGroupInvite,
  checkMessageViolation,
  handleRuleViolation,
  handleGroupDefenseUpdate,
  isApologyText,
  handleApologyMessage,
  approveAndRestoreAdmin,
  liftGroupLockdown,
};
