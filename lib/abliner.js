const crypto = require('crypto');

const ABLINER_BASE_URL = (process.env.ABLINER_BASE_URL || 'https://abliner.net/api/v1').replace(/\/+$/, '');

const COIN_PACKAGES = [
  { amount: 500, coins: 10, label: '10 Coins — TSh 500' },
  { amount: 1000, coins: 100, label: '100 Coins — TSh 1,000 (Video, Picha & Voice)' },
  { amount: 2500, coins: 1000, label: 'OFA: 1,000 Coins — TSh 2,500' },
];

function getAblinerCredentials() {
  const apiKey = String(process.env.ABLINER_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  const webhookSecret = String(process.env.ABLINER_WEBHOOK_SECRET || '').trim().replace(/^['"]|['"]$/g, '');
  return { apiKey, webhookSecret };
}

function getAblinerConfigStatus() {
  const { apiKey, webhookSecret } = getAblinerCredentials();
  return {
    configured: Boolean(apiKey && webhookSecret),
    hasApiKey: Boolean(apiKey),
    hasWebhookSecret: Boolean(webhookSecret),
    baseUrl: ABLINER_BASE_URL,
  };
}

function resolveCoinPackage(rawAmount) {
  const amount = Math.floor(Number(String(rawAmount || '').replace(/[^\d.]/g, '')));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return COIN_PACKAGES.find((p) => p.amount === amount) || null;
}

function normalizeMobileMoneyPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/[^0-9]/g, '');
  if (!digits) {
    return { ok: false, error: 'Weka namba ya simu ya Tanzania (255...) au Uganda (256...).' };
  }
  let phone = digits;
  if (phone.startsWith('0') && phone.length === 10) {
    phone = `255${phone.slice(1)}`;
  }
  if (phone.startsWith('255') && phone.length === 12) {
    return { ok: true, phone, currency: 'TZS', country: 'Tanzania' };
  }
  if (phone.startsWith('256') && phone.length === 12) {
    return { ok: true, phone, currency: 'UGX', country: 'Uganda' };
  }
  return {
    ok: false,
    error: 'Namba lazima ianze na *255* (Tanzania) au *256* (Uganda), mfano: 255712345678 au 256771234567.',
  };
}

function buildCoinPromptText(prefix = '.', currentCoins = 0) {
  return [
    `╭───────────────────────────╮`,
    `│  🪙 *COIN ZAKO ZIMEISHA*`,
    `╰───────────────────────────╯`,
    ``,
    `Salio lako sasa: *${Math.max(0, Number(currentCoins) || 0)} coins*`,
    `Ili kuendelea kutumia Tanza-MD, chagua kifurushi:`,
    ``,
    `┆ *TSh 500*  ➜  *10 coins*`,
    `┆ *TSh 1,000* ➜ *100 coins* (Video, Picha & Voice)`,
    `┆ *OFA: TSh 2,500* ➜ *1,000 coins* 🔥`,
    ``,
    `💡 *Matumizi ya Coin:*`,
    `┆ Text / Translate / Code: *1 coin*`,
    `┆ Powerful / Voice / Transcribe / Image: *2 coins*`,
    `┆ Video Studio: *10 coins*  ·  Shield: *5 coins*`,
    ``,
    `📲 *Jinsi ya kulipia (255 TZ / 256 UG):*`,
    `Andika: *${prefix}getcoin <namba> <kiasi>*`,
    `Mfano:`,
    `• \`${prefix}getcoin 255712345678 500\``,
    `• \`${prefix}getcoin 255712345678 1000\``,
    `• \`${prefix}getcoin 255712345678 2500\``,
    `• \`${prefix}getcoin 256771234567 1000\``,
    ``,
    `_Malipo yanatumwa moja kwa moja kwenye simu yako (USSD Push) kupitia Abliner._`,
  ].join('\n');
}

function signDepositPayload(rawBody, webhookSecret) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return { timestamp, signature };
}

function verifyWebhookSignature(rawBody, signatureHeader, timestampHeader) {
  const { webhookSecret } = getAblinerCredentials();
  if (!webhookSecret) return { ok: false, error: 'ABLINER_WEBHOOK_SECRET haijawekwa kwenye server.' };
  const sig = String(signatureHeader || '').trim();
  const ts = String(timestampHeader || '').trim();
  if (!sig || !ts) return { ok: false, error: 'Missing webhook signature headers.' };

  const tsNum = parseInt(ts, 10);
  if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) {
    return { ok: false, error: 'Webhook timestamp outside 5-minute tolerance.' };
  }

  const expectedHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${ts}.${rawBody}`)
    .digest('hex');

  try {
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: 'Invalid webhook signature.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Malformed webhook signature.' };
  }
}

async function createMobileMoneyDeposit({ phone, currency, amount, reference, callbackUrl = '' }) {
  const { apiKey, webhookSecret } = getAblinerCredentials();
  if (!apiKey || !webhookSecret) {
    return {
      ok: false,
      status: 503,
      error: 'Mfumo wa malipo (Abliner) haujaunganishwa bado. Weka ABLINER_API_KEY na ABLINER_WEBHOOK_SECRET kwenye Environment Variables za server.',
    };
  }

  const payloadObj = {
    amount: Math.floor(Number(amount)),
    method: 'mobile',
    phone,
    currency,
    reference,
  };
  if (callbackUrl && /^https:\/\//i.test(callbackUrl)) {
    payloadObj.callback_url = callbackUrl;
  }

  const rawBody = JSON.stringify(payloadObj);
  const { timestamp, signature } = signDepositPayload(rawBody, webhookSecret);

  try {
    const resp = await fetch(`${ABLINER_BASE_URL}/deposits`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': reference,
        'x-abliner-timestamp': timestamp,
        'x-abliner-signature': signature,
      },
      body: rawBody,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        error: data?.message || data?.error || `Abliner error (HTTP ${resp.status})`,
        raw: data,
      };
    }
    return {
      ok: true,
      id: data?.id || data?.data?.id || reference,
      reference: data?.reference || reference,
      paymentStatus: String(data?.status || data?.data?.status || 'pending').toLowerCase(),
      raw: data,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err?.message || 'Imeshindwa kuwasiliana na Abliner API.',
    };
  }
}

async function checkTransactionStatus(txId) {
  const { apiKey } = getAblinerCredentials();
  if (!apiKey || !txId) {
    return { ok: false, error: 'Missing API key or transaction ID.' };
  }
  try {
    const url = `${ABLINER_BASE_URL}/transactions?id=${encodeURIComponent(String(txId))}`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return { ok: false, status: resp.status, error: data?.message || data?.error || `HTTP ${resp.status}` };
    }
    const tx = Array.isArray(data?.data) ? data.data[0] : (data?.data || data?.transaction || data);
    const rawStatus = String(tx?.status || data?.status || 'pending').toLowerCase();
    return {
      ok: true,
      status: rawStatus,
      isCompleted: ['completed', 'paid', 'success', 'succeeded'].includes(rawStatus),
      isFailed: ['failed', 'cancelled', 'canceled', 'expired', 'rejected'].includes(rawStatus),
      raw: tx,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Status check failed.' };
  }
}

module.exports = {
  ABLINER_BASE_URL,
  COIN_PACKAGES,
  getAblinerConfigStatus,
  resolveCoinPackage,
  normalizeMobileMoneyPhone,
  buildCoinPromptText,
  signDepositPayload,
  verifyWebhookSignature,
  createMobileMoneyDeposit,
  checkTransactionStatus,
};
