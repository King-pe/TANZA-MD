const path = require('path');

function normalizePhone(input) {
  if (!input) return '';
  let digits = String(input).replace(/[^0-9]/g, '');
  if (digits.startsWith('0') && digits.length >= 9) {
    digits = '255' + digits.slice(1);
  }
  return digits;
}

function normalizeOrigin(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  const withProto = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost')
    ) {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

function detectPlatformUrl() {
  const candidates = [
    process.env.DEPLOYED_URL,
    process.env.RENDER_EXTERNAL_URL,
    process.env.APP_URL,
    process.env.PUBLIC_URL,
    process.env.RAILWAY_PUBLIC_DOMAIN,
    process.env.KOYEB_PUBLIC_DOMAIN,
    process.env.FLY_APP_NAME ? `${process.env.FLY_APP_NAME}.fly.dev` : '',
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.VERCEL_URL,
  ];
  for (const candidate of candidates) {
    const origin = normalizeOrigin(candidate);
    if (origin) return origin;
  }
  return '';
}

const MENU_IMAGE_FILE = path.join(__dirname, 'public', 'assets', 'kazamoyo', 'image_3181a184.png');
const OFFICIAL_GROUP_INVITE_CODE = 'DF7gDUIshcFHwSSnQBsclP';
const OFFICIAL_GROUP_INVITE_URL = `https://chat.whatsapp.com/${OFFICIAL_GROUP_INVITE_CODE}`;
const OFFICIAL_CHANNEL_INVITE_CODE = '0029VbEYIncBVJl2RNSQ233d';
const OFFICIAL_CHANNEL_URL = `https://whatsapp.com/channel/${OFFICIAL_CHANNEL_INVITE_CODE}`;

const config = {
  botName: 'Tanza-MD',
  botSlug: 'tanza-md',
  prefix: process.env.PREFIX || '.',
  ownerNumber: normalizePhone(process.env.OWNER_NUMBER || ''),
  defaultMode: process.env.BOT_MODE === 'public' ? 'public' : 'private',
  deployedUrl: detectPlatformUrl(),
  pingIntervalMs: Math.max(60000, Number(process.env.PING_INTERVAL_MS) || 180000),
  officialGroupInviteCode: OFFICIAL_GROUP_INVITE_CODE,
  officialGroupInvite: OFFICIAL_GROUP_INVITE_URL,
  officialChannelInviteCode: OFFICIAL_CHANNEL_INVITE_CODE,
  officialChannelUrl: OFFICIAL_CHANNEL_URL,
  menuImageFile: MENU_IMAGE_FILE,
  menuImagePublicPath: '/assets/kazamoyo/image_3181a184.png',
  thumbImageUrl: (process.env.THUMB_IMAGE || '').trim(),
  tanzaAi: {
    baseUrl: (process.env.TANZA_AI_BASE_URL || 'https://www.ptaditech.xyz/api/v1').replace(/\/+$/, ''),
    defaultModel: 'tanza-ai-fast',
    powerfulModel: 'tanza-ai-powerful',
    defaultMaleVoice: 'Charon',
    timeoutMs: 30000,
    videoTimeoutMs: 90000,
  },
  normalizePhone,
  normalizeOrigin,
  detectPlatformUrl,
};

module.exports = config;
