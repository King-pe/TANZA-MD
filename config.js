const path = require('path');

function normalizePhone(input) {
  if (!input) return '';
  let digits = String(input).replace(/[^0-9]/g, '');
  if (digits.startsWith('0') && digits.length >= 9) {
    digits = '255' + digits.slice(1);
  }
  return digits;
}

const MENU_IMAGE_FILE = path.join(process.cwd(), 'public', 'assets', 'kazamoyo', 'image_3181a184.png');

const config = {
  botName: 'Tanza-MD',
  botSlug: 'tanza-md',
  prefix: process.env.PREFIX || '.',
  ownerNumber: normalizePhone(process.env.OWNER_NUMBER || ''),
  defaultMode: process.env.BOT_MODE === 'public' ? 'public' : 'private',
  deployedUrl: (process.env.DEPLOYED_URL || process.env.RENDER_EXTERNAL_URL || '').trim(),
  pingIntervalMs: Math.max(60000, Number(process.env.PING_INTERVAL_MS) || 240000),
  menuImageFile: MENU_IMAGE_FILE,
  menuImagePublicPath: '/assets/kazamoyo/image_3181a184.png',
  thumbImageUrl: (process.env.THUMB_IMAGE || '').trim(),
  tanzaAi: {
    baseUrl: (process.env.TANZA_AI_BASE_URL || 'https://www.ptaditech.xyz/api/v1').replace(/\/+$/, ''),
    defaultModel: 'tanza-ai-fast',
    powerfulModel: 'tanza-ai-powerful',
    timeoutMs: 30000,
  },
  normalizePhone,
};

module.exports = config;
