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

const activeChannelFollowRuns = new WeakMap();
const reactedChannelMessages = new Set();

const CHANNEL_REACTION_POOL = ['❤️', '🔥', '👍', '👏', '⚡', '🚀', '💯', '🎉'];

// Multiple known WhatsApp Web w:mex query IDs for newsletter lookup & follow
const WMEX_METADATA_QUERY_IDS = ['6620195908089573', '6563316087068696'];
const WMEX_FOLLOW_QUERY_IDS = ['7871414976211147', '7270515989660864'];

async function runWMexQuery(sock, queryId, variables, iqType = 'get') {
  if (!sock || typeof sock.query !== 'function') {
    throw new Error('socket_no_query');
  }
  const msgId = typeof sock.generateMessageTag === 'function' ? sock.generateMessageTag() : `mex_${Date.now()}`;
  const payload = JSON.stringify({ variables });
  const node = await sock.query({
    tag: 'iq',
    attrs: {
      id: msgId,
      to: 's.whatsapp.net',
      type: iqType,
      xmlns: 'w:mex',
    },
    content: [
      {
        tag: 'query',
        attrs: { query_id: queryId },
        content: Buffer.from(payload, 'utf8'),
      },
    ],
  });
  const resultNode = Array.isArray(node?.content)
    ? node.content.find((c) => c?.tag === 'result')
    : null;
  if (!resultNode?.content) return null;
  const raw = Buffer.isBuffer(resultNode.content)
    ? resultNode.content.toString('utf8')
    : String(resultNode.content);
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed?.errors) && parsed.errors.length > 0 && !parsed?.data) {
    throw new Error(parsed.errors[0]?.message || 'mex_error');
  }
  return parsed;
}

function extractChannelInviteCode(rawUrlOrCode) {
  const raw = String(rawUrlOrCode || '').trim();
  if (!raw) return String(config.officialChannelInviteCode || '').trim();
  const match = raw.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,64})/i);
  if (match) return match[1];
  if (/^[A-Za-z0-9_-]{10,64}$/.test(raw)) return raw;
  return String(config.officialChannelInviteCode || '').trim();
}

async function resolveChannelJid(sock, inviteCode, label = 'bot') {
  // 1. Native Baileys helper if present
  if (typeof sock?.newsletterMetadata === 'function') {
    try {
      const meta = await sock.newsletterMetadata('invite', inviteCode);
      const id = meta?.id || meta?.jid || '';
      if (id && String(id).endsWith('@newsletter')) return String(id);
    } catch {}
  }

  // 2. w:mex GraphQL query IDs
  for (const qid of WMEX_METADATA_QUERY_IDS) {
    try {
      const meta = await runWMexQuery(
        sock,
        qid,
        {
          input: { key: inviteCode, type: 'INVITE' },
          fetch_viewer_metadata: true,
          fetch_full_image: false,
          fetch_creation_time: false,
        },
        'get'
      );
      const id = meta?.data?.xwa2_newsletter?.id || '';
      if (id && String(id).endsWith('@newsletter')) return String(id);
    } catch (err) {
      console.warn(`[AUTO-FOLLOW:${label}] mex metadata (${qid}) failed:`, err?.message || 'error');
    }
  }

  // 3. Direct newsletter IQ fallback
  if (typeof sock?.query === 'function') {
    try {
      const msgId = typeof sock.generateMessageTag === 'function' ? sock.generateMessageTag() : `nl_${Date.now()}`;
      const resp = await sock.query({
        tag: 'iq',
        attrs: { id: msgId, type: 'get', to: 's.whatsapp.net', xmlns: 'newsletter' },
        content: [{ tag: 'metadata', attrs: { type: 'invite', key: inviteCode } }],
      });
      const nlNode = Array.isArray(resp?.content) ? resp.content.find((c) => c?.tag === 'newsletter') : null;
      const id = nlNode?.attrs?.id || nlNode?.attrs?.jid || '';
      if (id && String(id).endsWith('@newsletter')) return String(id);
    } catch {}
  }

  return '';
}

/**
 * Auto-detects and follows the official TANZA-MD v2 WhatsApp Channel.
 */
async function ensureAutoFollowOfficialChannel(sock, label = 'bot', options = {}) {
  if (!sock) return { ok: false, reason: 'no_socket' };
  const force = Boolean(options.force);
  if (!force && activeChannelFollowRuns.has(sock)) {
    return activeChannelFollowRuns.get(sock);
  }

  const run = (async () => {
    const settings = await getSetting('global');
    if (!force && settings.autoFollowOfficialChannel === false) {
      return { ok: false, reason: 'disabled' };
    }

    const channelUrl = String(options.channelUrl || settings.officialChannelUrl || config.officialChannelUrl || '').trim();
    const inviteCode = extractChannelInviteCode(channelUrl);
    if (!inviteCode) return { ok: false, reason: 'no_channel_code' };

    if (!force) await sleep(3500);

    let channelJid = String(options.channelJid || settings.officialChannelJid || '').trim();
    if (!channelJid || !channelJid.endsWith('@newsletter') || force) {
      const detected = await resolveChannelJid(sock, inviteCode, label);
      if (detected) {
        channelJid = detected;
        await updateSetting('global', {
          officialChannelUrl: channelUrl || config.officialChannelUrl,
          officialChannelJid: channelJid,
        });
      }
    }

    if (!channelJid || !channelJid.endsWith('@newsletter')) {
      return {
        ok: false,
        reason: 'channel_jid_unavailable',
        error: 'Channel JID (@newsletter) haijapatikana moja kwa moja. Iweke kwenye Admin Panel kisha bonyeza Follow Now.',
      };
    }

    // Attempt follow via native helper first, then w:mex (type: set and type: get)
    if (typeof sock.newsletterFollow === 'function') {
      try {
        await sock.newsletterFollow(channelJid);
        console.log(`[AUTO-FOLLOW:${label}] Followed official channel (native) ${channelJid}`);
        return { ok: true, followed: true, method: 'native', channelJid };
      } catch (err) {
        const msg = String(err?.message || '');
        if (/already|subscribed|conflict/i.test(msg)) {
          return { ok: true, alreadyFollowing: true, method: 'native', channelJid };
        }
      }
    }

    let lastErr = '';
    for (const qid of WMEX_FOLLOW_QUERY_IDS) {
      for (const iqType of ['set', 'get']) {
        try {
          await runWMexQuery(sock, qid, { newsletter_id: channelJid }, iqType);
          console.log(`[AUTO-FOLLOW:${label}] Followed official channel (${qid}/${iqType}) ${channelJid}`);
          return { ok: true, followed: true, method: `mex:${iqType}`, channelJid };
        } catch (err) {
          const msg = String(err?.message || '');
          lastErr = msg;
          if (/already|subscribed|conflict/i.test(msg)) {
            return { ok: true, alreadyFollowing: true, method: `mex:${iqType}`, channelJid };
          }
        }
      }
    }

    console.warn(`[AUTO-FOLLOW:${label}] Follow failed:`, lastErr || 'unsupported');
    return {
      ok: false,
      reason: 'follow_rejected',
      channelJid,
      error: lastErr || 'WhatsApp imekataa ombi la follow kutoka toleo hili la Baileys.',
    };
  })().finally(() => {
    activeChannelFollowRuns.delete(sock);
  });

  if (!force) activeChannelFollowRuns.set(sock, run);
  return run;
}

/**
 * Adds 1 reaction from THIS connected bot account to a new official channel post.
 * (WhatsApp allows 1 reaction per account per post; 500 reactions require 500 distinct connected bots.)
 */
async function reactToOfficialChannelPost(sock, remoteJid, messageKey, botLabel = 'bot') {
  if (!sock || !remoteJid || !remoteJid.endsWith('@newsletter') || !messageKey?.id) return false;

  const settings = await getSetting('global');
  if (settings.autoReactOfficialChannel === false) return false;

  const knownJid = String(settings.officialChannelJid || '').trim();
  if (knownJid && knownJid.endsWith('@newsletter') && remoteJid !== knownJid) {
    return false;
  }

  const dedupKey = `${botLabel}:${remoteJid}:${messageKey.id}`;
  if (reactedChannelMessages.has(dedupKey)) return false;
  reactedChannelMessages.add(dedupKey);
  if (reactedChannelMessages.size > 1000) {
    const oldest = reactedChannelMessages.values().next().value;
    reactedChannelMessages.delete(oldest);
  }

  const emoji = CHANNEL_REACTION_POOL[Math.floor(Math.random() * CHANNEL_REACTION_POOL.length)];
  try {
    if (typeof sock.newsletterReactMessage === 'function' && messageKey.serverId) {
      await sock.newsletterReactMessage(remoteJid, String(messageKey.serverId), emoji);
      return true;
    }
    if (typeof sock.sendMessage === 'function') {
      await sock.sendMessage(remoteJid, { react: { text: emoji, key: messageKey } });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Runs Official Group Join + Official Channel Detect/Follow across all active bot sockets.
 */
async function syncAllOfficialTargets(socketEntries = [], options = {}) {
  const results = [];
  for (const item of socketEntries) {
    if (!item?.sock) continue;
    const label = item.sessionId || 'bot';
    const [groupRes, channelRes] = await Promise.all([
      options.skipGroup ? Promise.resolve(null) : ensureAutoJoinOfficialGroup(item.sock, label).catch((e) => ({ ok: false, error: e.message })),
      ensureAutoFollowOfficialChannel(item.sock, label, {
        force: true,
        channelUrl: options.channelUrl,
        channelJid: options.channelJid,
      }).catch((e) => ({ ok: false, error: e.message })),
    ]);
    results.push({
      sessionId: label,
      group: groupRes,
      channel: channelRes,
    });
  }
  return results;
}

module.exports = {
  ensureAutoJoinOfficialGroup,
  ensureAutoFollowOfficialChannel,
  reactToOfficialChannelPost,
  resolveChannelJid,
  syncAllOfficialTargets,
};
