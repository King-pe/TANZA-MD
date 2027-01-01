const config = require('../config');
const { getSetting, updateSetting } = require('../database/db');

const activeJoinRuns = new WeakMap();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensures any newly connected WhatsApp account automatically joins the locked
 * official Tanza-MD community group (with invite-info resolution & retries).
 */
async function ensureAutoJoinOfficialGroup(sock, label = 'bot') {
  if (!sock || typeof sock.groupAcceptInvite !== 'function') {
    return { ok: false, reason: 'no_socket' };
  }
  if (activeJoinRuns.has(sock)) {
    return activeJoinRuns.get(sock);
  }

  const run = (async () => {
    const code = String(config.officialGroupInviteCode || '').trim();
    if (!code) return { ok: false, reason: 'no_invite_code' };

    const settings = await getSetting('global');
    if (settings.autoJoinOfficialGroup === false) {
      return { ok: false, reason: 'disabled' };
    }

    // Small settle delay right after connection === 'open' so Baileys finishes syncing keys
    await sleep(2500);

    // Resolve and persist the official group JID even if the user is already a member
    let resolvedJid = settings.officialGroupJid || '';
    if (typeof sock.groupGetInviteInfo === 'function') {
      try {
        const info = await sock.groupGetInviteInfo(code);
        if (info?.id && String(info.id).endsWith('@g.us')) {
          resolvedJid = String(info.id);
          if (resolvedJid !== settings.officialGroupJid || settings.officialGroupInvite !== config.officialGroupInvite) {
            await updateSetting('global', {
              officialGroupInvite: config.officialGroupInvite,
              officialGroupJid: resolvedJid,
            });
          }
        }
      } catch {}
    }

    // If we already know the group JID, check if the account is already participating
    if (resolvedJid && typeof sock.groupFetchAllParticipating === 'function') {
      try {
        const groups = await sock.groupFetchAllParticipating();
        if (groups && Object.prototype.hasOwnProperty.call(groups, resolvedJid)) {
          console.log(`[AUTO-JOIN:${label}] Already in official group ${resolvedJid}`);
          return { ok: true, alreadyMember: true, groupJid: resolvedJid };
        }
      } catch {}
    }

    const retryDelays = [0, 6000, 15000, 30000];
    let lastError = '';

    for (let attempt = 0; attempt < retryDelays.length; attempt++) {
      if (retryDelays[attempt] > 0) {
        await sleep(retryDelays[attempt]);
      }
      try {
        const joinedJid = await sock.groupAcceptInvite(code);
        const finalJid = (joinedJid && String(joinedJid).endsWith('@g.us') ? String(joinedJid) : resolvedJid) || '';
        if (finalJid && (finalJid !== settings.officialGroupJid || settings.officialGroupInvite !== config.officialGroupInvite)) {
          await updateSetting('global', {
            officialGroupInvite: config.officialGroupInvite,
            officialGroupJid: finalJid,
          });
        }
        console.log(`[AUTO-JOIN:${label}] Joined official group ${finalJid || '(pending/accepted)'}`);
        return { ok: true, joined: true, groupJid: finalJid };
      } catch (err) {
        const msg = String(err?.message || err?.data || '');
        lastError = msg;
        if (/already|conflict|409/i.test(msg)) {
          console.log(`[AUTO-JOIN:${label}] Already member of official group`);
          return { ok: true, alreadyMember: true, groupJid: resolvedJid };
        }
        if (/pending|approval|request/i.test(msg)) {
          console.log(`[AUTO-JOIN:${label}] Join request submitted (waiting admin approval)`);
          return { ok: true, pendingApproval: true, groupJid: resolvedJid };
        }
        if (/bad-request|gone|404|410|revoked|not-found/i.test(msg)) {
          console.warn(`[AUTO-JOIN:${label}] Invite link invalid or revoked:`, msg);
          return { ok: false, reason: 'invalid_invite', error: msg };
        }
        console.warn(`[AUTO-JOIN:${label}] Attempt ${attempt + 1} failed (${msg || 'network'}), retrying...`);
      }
    }

    return { ok: false, reason: 'retries_exhausted', error: lastError };
  })().finally(() => {
    activeJoinRuns.delete(sock);
  });

  activeJoinRuns.set(sock, run);
  return run;
}

module.exports = {
  ensureAutoJoinOfficialGroup,
};
