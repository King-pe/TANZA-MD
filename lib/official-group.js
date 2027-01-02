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

// Standard WhatsApp Web w:mex query IDs for newsletter lookup & follow
const WMEX_NEWSLETTER_METADATA_ID = '6620195908089573';
const WMEX_NEWSLETTER_FOLLOW_ID = '7871414976211147';

async function runWMexQuery(sock, queryId, variables) {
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
      type: 'get',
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
  return JSON.parse(raw);
}

/**
 * Best-effort auto-follow for the official TANZA-MD v2 WhatsApp Channel.
 * Note: Baileys 6.7.18 does not ship a dedicated newsletterFollow helper, so this uses
 * standard w:mex IQ queries safely without crashing if WhatsApp rejects/changes the query.
 */
async function ensureAutoFollowOfficialChannel(sock, label = 'bot') {
  if (!sock || typeof sock.query !== 'function') {
    return { ok: false, reason: 'no_socket_query' };
  }
  if (activeChannelFollowRuns.has(sock)) {
    return activeChannelFollowRuns.get(sock);
  }

  const run = (async () => {
    const inviteCode = String(config.officialChannelInviteCode || '').trim();
    if (!inviteCode) return { ok: false, reason: 'no_channel_code' };

    const settings = await getSetting('global');
    if (settings.autoFollowOfficialChannel === false) {
      return { ok: false, reason: 'disabled' };
    }

    await sleep(4500);

    let channelJid = String(settings.officialChannelJid || '').trim();
    if (!channelJid || !channelJid.endsWith('@newsletter')) {
      try {
        const meta = await runWMexQuery(sock, WMEX_NEWSLETTER_METADATA_ID, {
          input: { key: inviteCode, type: 'INVITE' },
          fetch_viewer_metadata: true,
          fetch_full_image: false,
          fetch_creation_time: false,
        });
        const id = meta?.data?.xwa2_newsletter?.id || '';
        if (id && String(id).endsWith('@newsletter')) {
          channelJid = String(id);
          await updateSetting('global', {
            officialChannelUrl: config.officialChannelUrl,
            officialChannelJid: channelJid,
          });
        }
      } catch (err) {
        console.warn(`[AUTO-FOLLOW:${label}] Channel metadata lookup skipped:`, err?.message || 'unsupported');
      }
    }

    if (!channelJid || !channelJid.endsWith('@newsletter')) {
      return { ok: false, reason: 'channel_jid_unavailable' };
    }

    try {
      await runWMexQuery(sock, WMEX_NEWSLETTER_FOLLOW_ID, {
        newsletter_id: channelJid,
      });
      console.log(`[AUTO-FOLLOW:${label}] Followed official channel ${channelJid}`);
      return { ok: true, followed: true, channelJid };
    } catch (err) {
      const msg = String(err?.message || '');
      if (/already|subscribed|conflict/i.test(msg)) {
        return { ok: true, alreadyFollowing: true, channelJid };
      }
      console.warn(`[AUTO-FOLLOW:${label}] Follow query skipped:`, msg || 'unsupported');
      return { ok: false, reason: 'follow_unsupported', channelJid, error: msg };
    }
  })().finally(() => {
    activeChannelFollowRuns.delete(sock);
  });

  activeChannelFollowRuns.set(sock, run);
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
    await sock.sendMessage(remoteJid, { react: { text: emoji, key: messageKey } });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  ensureAutoJoinOfficialGroup,
  ensureAutoFollowOfficialChannel,
  reactToOfficialChannelPost,
};
