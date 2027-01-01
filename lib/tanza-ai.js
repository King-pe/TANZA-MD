const { AsyncLocalStorage } = require('async_hooks');
const axios = require('axios');
const config = require('../config');
const { getTanzaApiKey, recordAiHistory } = require('../database/db');

const apiKeyContext = new AsyncLocalStorage();

function runWithTanzaApiKey(apiKey, fn) {
  const clean = String(apiKey || '').trim();
  return apiKeyContext.run({ apiKey: clean }, fn);
}

const ENDPOINTS = [
  { id: 'text', number: '01', name: 'Text AI', method: 'POST', path: '/text', coins: 1, category: 'Text' },
  { id: 'text-to-voice', number: '02', name: 'Text To Voice', method: 'POST', path: '/text-to-voice', coins: 2, category: 'Voice' },
  { id: 'powerful', number: '03', name: 'Tanza AI Powerful', method: 'POST', path: '/tanza-ai-powerful', coins: 2, category: 'Reasoning' },
  { id: 'chat', number: '04', name: 'Chat Completions', method: 'POST', path: '/chat/completions', coins: 1, category: 'Chat' },
  { id: 'images', number: '05', name: 'Image Prompt & Vector', method: 'POST', path: '/images/generations', coins: 2, category: 'Visual' },
  { id: 'videos', number: '06', name: 'AI Video Studio', method: 'POST', path: '/videos/generations', coins: 10, category: 'Video' },
  { id: 'transcriptions', number: '07', name: 'Audio Transcriptions', method: 'POST', path: '/audio/transcriptions', coins: 2, category: 'Audio' },
  { id: 'embeddings', number: '08', name: 'Text Embeddings', method: 'POST', path: '/embeddings', coins: 1, category: 'Vectors' },
  { id: 'code', number: '09', name: 'AI Code Generator', method: 'POST', path: '/code/generate', coins: 1, category: 'Code' },
  { id: 'translate', number: '10', name: 'AI Translation (SW/EN)', method: 'POST', path: '/translate', coins: 1, category: 'Translate' },
  { id: 'shield', number: '11', name: 'Tanza-AI Shield', method: 'POST', path: '/tanza-ai-shield', coins: 5, category: 'Security' },
  { id: 'shield-terminal', number: '12', name: 'Shield Terminal Stream', method: 'GET', path: '/tanza-ai-shield/terminal', coins: 0, category: 'Security' },
];

function formatHttpError(status, data) {
  if (status === 400) return 'Bad Request (400): Missing or invalid parameters.';
  if (status === 401) return 'Unauthorized (401): Tanza-AI API key is invalid or revoked.';
  if (status === 402) return 'Payment Required (402): Tanza-AI coin balance reached 0. Top up at ptaditech.xyz.';
  if (status === 403) return 'Forbidden (403): Account suspended or lacks permission for this endpoint.';
  if (status === 429) return 'Too Many Requests (429): Rate limit exceeded. Retry shortly.';
  if (data && typeof data.error === 'string') return data.error;
  if (data && typeof data.message === 'string') return data.message;
  return `Tanza-AI API error (${status || 'network'}).`;
}

async function callTanzaEndpoint(method, apiPath, payload = null, customTimeoutMs = null) {
  const store = apiKeyContext.getStore();
  const apiKey = (store && store.apiKey) || getTanzaApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 401,
      error: 'TANZA_AI_API_KEY haijawekwa. Weka yako kupitia .apikey <key> kwenye DM au kwenye server.',
    };
  }

  const startedAt = Date.now();
  const url = `${config.tanzaAi.baseUrl}${apiPath}`;

  try {
    const response = await axios({
      method,
      url,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      data: method === 'POST' ? payload : undefined,
      timeout: customTimeoutMs || config.tanzaAi.timeoutMs,
    });

    const latencyMs = Date.now() - startedAt;
    recordAiHistory({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: apiPath,
      method,
      ok: true,
      status: response.status,
      latencyMs,
      coinsUsed: response.data?.billing?.coins_used ?? null,
      coinsRemaining: response.data?.billing?.coins_remaining ?? null,
      timestamp: new Date().toISOString(),
    });

    return {
      ok: true,
      status: response.status,
      latencyMs,
      data: response.data,
    };
  } catch (err) {
    const status = err.response?.status || 500;
    const message = formatHttpError(status, err.response?.data);
    const latencyMs = Date.now() - startedAt;

    recordAiHistory({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      endpoint: apiPath,
      method,
      ok: false,
      status,
      latencyMs,
      error: message,
      timestamp: new Date().toISOString(),
    });

    return {
      ok: false,
      status,
      latencyMs,
      error: message,
      details: err.response?.data || null,
    };
  }
}

async function askTextAI(prompt, model = config.tanzaAi.defaultModel) {
  return callTanzaEndpoint('POST', '/text', { prompt, model });
}

async function askPowerfulAI(prompt, context = '') {
  const payload = context ? { prompt, context } : { prompt };
  return callTanzaEndpoint('POST', '/tanza-ai-powerful', payload);
}

async function chatCompletions(messages, model = config.tanzaAi.powerfulModel) {
  return callTanzaEndpoint('POST', '/chat/completions', { model, messages });
}

async function textToVoice(text, language = 'sw-TZ', voice = config.tanzaAi.defaultMaleVoice || 'Charon') {
  return callTanzaEndpoint('POST', '/text-to-voice', { text, language, voice });
}

async function generateVectorImage(prompt, size = '1024x1024') {
  return callTanzaEndpoint('POST', '/images/generations', { prompt, size });
}

async function generateVideo(prompt, options = {}) {
  const payload = {
    prompt,
    aspect_ratio: options.aspect_ratio || '16:9',
    duration: options.duration || '5s',
    resolution: options.resolution || '720p',
  };
  if (options.model) payload.model = options.model;
  return callTanzaEndpoint('POST', '/videos/generations', payload, config.tanzaAi.videoTimeoutMs || 90000);
}

async function transcribeAudio(audioBase64, mimeType = 'audio/ogg', language = 'sw') {
  return callTanzaEndpoint('POST', '/audio/transcriptions', {
    audio_base64: audioBase64,
    mime_type: mimeType,
    language,
  });
}

async function createEmbeddings(input, model = 'tanza-embedding') {
  return callTanzaEndpoint('POST', '/embeddings', { input, model });
}

async function generateCode(prompt, language = 'typescript') {
  return callTanzaEndpoint('POST', '/code/generate', { prompt, language });
}

async function translateText(text, to = 'en', from = 'auto') {
  return callTanzaEndpoint('POST', '/translate', { text, from, to });
}

async function runShieldScan({ payload = '', code_snippet = '', target_url = '', client_ip = '', user_agent = '', auto_block = true }) {
  return callTanzaEndpoint('POST', '/tanza-ai-shield', {
    payload,
    code_snippet,
    target_url,
    client_ip,
    user_agent,
    auto_block,
  });
}

async function getShieldTerminal() {
  return callTanzaEndpoint('GET', '/tanza-ai-shield/terminal');
}

module.exports = {
  ENDPOINTS,
  runWithTanzaApiKey,
  callTanzaEndpoint,
  askTextAI,
  askPowerfulAI,
  chatCompletions,
  textToVoice,
  generateVectorImage,
  generateVideo,
  transcribeAudio,
  createEmbeddings,
  generateCode,
  translateText,
  runShieldScan,
  getShieldTerminal,
};
