const axios = require('axios');

const USER_AGENT =
  'Mozilla/5.0 (compatible; TanzaMD/1.0; +https://chat.whatsapp.com/DF7gDUIshcFHwSSnQBsclP)';

const WMO_CODES_SW = {
  0: '☀️ Anga safi (Jua)',
  1: '🌤️ Jua na mawingu machache',
  2: '⛅ Mawingu kiasi',
  3: '☁️ Mawingu mengi',
  45: '🌫️ Ukungu',
  48: '🌫️ Ukungu mzito',
  51: '🌦️ Manyunyu madogo',
  53: '🌦️ Manyunyu ya kati',
  55: '🌧️ Manyunyu makali',
  56: '🌧️ Manyunyu ya baridi',
  57: '🌧️ Manyunyu mazito ya baridi',
  61: '🌦️ Mvua ndogo',
  63: '🌧️ Mvua ya kati',
  65: '🌧️ Mvua kubwa',
  66: '🌧️ Mvua ya baridi',
  67: '🌧️ Mvua kubwa ya baridi',
  71: '🌨️ Theluji ndogo',
  73: '🌨️ Theluji ya kati',
  75: '❄️ Theluji kubwa',
  77: '🌨️ Chembechembe za theluji',
  80: '🌦️ Mvua ya rasharasha',
  81: '🌧️ Mvua ya wastani',
  82: '⛈️ Mvua kali sana',
  85: '🌨️ Theluji kidogo',
  86: '❄️ Theluji kubwa',
  95: '⛈️ Radi na ngurumo',
  96: '⛈️ Radi na mvua ya mawe',
  99: '⛈️ Dhoruba kali ya radi',
};

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCharCode(n) : '';
    })
    .trim();
}

function getWindDirection(deg) {
  const dirs = ['Kask', 'Kask-Mash', 'Mash', 'Kus-Mash', 'Kus', 'Kus-Magh', 'Magh', 'Kask-Magh'];
  const idx = Math.round(((Number(deg) || 0) % 360) / 45) % 8;
  return dirs[idx];
}

async function getWeatherFromWttr(query) {
  const resp = await axios.get(`https://wttr.in/${encodeURIComponent(query)}?format=j1`, {
    timeout: 12000,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
  });
  const data = resp.data || {};
  const cur = data.current_condition?.[0];
  if (!cur) return null;
  const area = data.nearest_area?.[0] || {};
  const name = area.areaName?.[0]?.value || query;
  const region = area.region?.[0]?.value || '';
  const country = area.country?.[0]?.value || '';
  const locationLabel = Array.from(new Set([name, region, country].filter(Boolean))).join(', ');
  const desc = cur.weatherDesc?.[0]?.value || 'Hali ya kawaida';
  const lines = [
    `🌍 *Hali ya Hewa — ${locationLabel}*`,
    `━━━━━━━━━━━━━━━━━━`,
    `Hali: *${desc}*`,
    `🌡️ Joto: *${cur.temp_C}°C* (Linahisika: ${cur.FeelsLikeC}°C)`,
    `💧 Unyevu: *${cur.humidity}%*`,
    `💨 Upepo: *${cur.windspeedKmph} km/h* (${cur.winddir16Point || ''})`,
  ];
  if (Number(cur.pressure) > 0) {
    lines.push(`🧭 Shinikizo: *${cur.pressure} hPa*`);
  }
  const days = Array.isArray(data.weather) ? data.weather.slice(0, 3) : [];
  if (days.length > 0) {
    lines.push('', '📅 *Utabiri wa Siku 3:*');
    days.forEach((d, i) => {
      const label = i === 0 ? 'Leo' : i === 1 ? 'Kesho' : d.date;
      const midDesc = d.hourly?.[4]?.weatherDesc?.[0]?.value || '';
      lines.push(`• *${label}:* ${d.mintempC}°–${d.maxtempC}°C${midDesc ? ` · ${midDesc}` : ''}`);
    });
  }
  lines.push('', `_Chanzo: wttr.in (Free Live Weather)_`);
  return { ok: true, location: locationLabel, text: lines.join('\n') };
}

async function getWeatherReport(rawQuery) {
  const query = String(rawQuery || '').trim() || 'Dar es Salaam';

  // 1. Primary: Open-Meteo (free, no API key required)
  try {
    const geoResp = await axios.get('https://geocoding-api.open-meteo.com/v1/search', {
      params: { name: query, count: 1, language: 'en', format: 'json' },
      timeout: 12000,
      headers: { 'User-Agent': USER_AGENT },
    });

    const place = geoResp.data?.results?.[0];
    if (place) {
      const wxResp = await axios.get('https://api.open-meteo.com/v1/forecast', {
        params: {
          latitude: place.latitude,
          longitude: place.longitude,
          current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m,pressure_msl',
          daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
          timezone: 'auto',
          forecast_days: 3,
        },
        timeout: 12000,
        headers: { 'User-Agent': USER_AGENT },
      });

      const cur = wxResp.data?.current || {};
      const daily = wxResp.data?.daily || {};
      const locParts = [place.name, place.admin1, place.country].filter(Boolean);
      const locationLabel = Array.from(new Set(locParts)).join(', ');
      const condition = WMO_CODES_SW[Number(cur.weather_code)] || '🌤️ Hali ya hewa ya kawaida';

      const lines = [
        `🌍 *Hali ya Hewa — ${locationLabel}*`,
        `━━━━━━━━━━━━━━━━━━`,
        `Hali: *${condition}*`,
        `🌡️ Joto: *${Math.round(Number(cur.temperature_2m))}°C* (Linahisika: ${Math.round(Number(cur.apparent_temperature))}°C)`,
        `💧 Unyevu: *${Math.round(Number(cur.relative_humidity_2m))}%*`,
        `💨 Upepo: *${Math.round(Number(cur.wind_speed_10m))} km/h* (${getWindDirection(cur.wind_direction_10m)})`,
      ];

      if (Number(cur.precipitation) > 0) {
        lines.push(`🌧️ Mvua ya sasa: *${cur.precipitation} mm*`);
      }
      if (Number.isFinite(Number(cur.pressure_msl))) {
        lines.push(`🧭 Shinikizo: *${Math.round(Number(cur.pressure_msl))} hPa*`);
      }

      if (Array.isArray(daily.time) && daily.time.length > 0) {
        lines.push('', '📅 *Utabiri wa Siku 3:*');
        for (let i = 0; i < Math.min(3, daily.time.length); i++) {
          const dateStr = daily.time[i];
          const dayLabel = i === 0 ? 'Leo' : i === 1 ? 'Kesho' : dateStr;
          const cond = WMO_CODES_SW[Number(daily.weather_code?.[i])] || '🌤️';
          const maxT = Math.round(Number(daily.temperature_2m_max?.[i] ?? 0));
          const minT = Math.round(Number(daily.temperature_2m_min?.[i] ?? 0));
          const rainProb = Math.round(Number(daily.precipitation_probability_max?.[i] ?? 0));
          lines.push(`• *${dayLabel}:* ${minT}°–${maxT}°C · ${cond} (Mvua ${rainProb}%)`);
        }
      }

      lines.push('', `_Chanzo: Open-Meteo · ${wxResp.data?.timezone || 'UTC'}_`);
      return { ok: true, location: locationLabel, text: lines.join('\n') };
    }
  } catch (err) {
    console.warn('[WEATHER] Open-Meteo failed, trying wttr.in fallback:', err?.response?.status || err?.message);
  }

  // 2. Fallback: wttr.in (free, no key, prevents HTTP 402 errors)
  try {
    const wttr = await getWeatherFromWttr(query);
    if (wttr?.ok) return wttr;
  } catch {}

  return { ok: false, error: `Mji, mkoa au nchi *"${query}"* haijapatikana. Jaribu jina kamili (mfano: Dar es Salaam, Arusha, Nairobi, London).` };
}

function parseRssItems(xml, maxItems = 7) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(String(xml || ''))) !== null && items.length < maxItems) {
    const block = match[1];
    const rawTitle = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
    const rawLink = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '';
    const rawPub = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '';
    const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '';

    let title = decodeXmlEntities(rawTitle);
    let source = decodeXmlEntities(rawSource);
    const link = decodeXmlEntities(rawLink);

    // Strip trailing " - Source Name" from Google News title when source is known
    if (source && title.endsWith(` - ${source}`)) {
      title = title.slice(0, -(` - ${source}`).length).trim();
    } else if (!source && title.includes(' - ')) {
      const idx = title.lastIndexOf(' - ');
      if (idx > 12) {
        source = title.slice(idx + 3).trim();
        title = title.slice(0, idx).trim();
      }
    }

    let timeLabel = '';
    if (rawPub) {
      const d = new Date(decodeXmlEntities(rawPub));
      if (!Number.isNaN(d.getTime())) {
        const diffMin = Math.max(1, Math.round((Date.now() - d.getTime()) / 60000));
        timeLabel = diffMin < 60 ? `${diffMin}m zilizopita` : diffMin < 1440 ? `${Math.round(diffMin / 60)}h zilizopita` : `${Math.round(diffMin / 1440)}d zilizopita`;
      }
    }

    if (title) {
      items.push({ title, source: source || 'Habari', link, timeLabel });
    }
  }
  return items;
}

async function fetchRss(url) {
  const resp = await axios.get(url, {
    timeout: 12000,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml' },
  });
  return parseRssItems(resp.data, 7);
}

async function getNewsReport(rawArg = '') {
  const input = String(rawArg || '').trim();
  const lower = input.toLowerCase();

  let heading = '🇹🇿 Habari Kuu za Tanzania';
  let urls = [];

  if (!lower || ['tz', 'tanzania', 'nyumbani', 'local'].includes(lower)) {
    heading = '🇹🇿 Habari Kuu za Tanzania';
    urls = [
      'https://news.google.com/rss?hl=sw&gl=TZ&ceid=TZ:sw',
      'https://news.google.com/rss?hl=en-TZ&gl=TZ&ceid=TZ:en',
    ];
  } else if (['world', 'dunia', 'duniani', 'global', 'kimataifa'].includes(lower)) {
    heading = '🌍 Habari Kuu za Duniani';
    urls = [
      'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en',
    ];
  } else if (['sports', 'sport', 'michezo', 'mpira'].includes(lower)) {
    heading = '⚽ Habari za Michezo';
    urls = [
      'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en-TZ&gl=TZ&ceid=TZ:en',
      'https://news.google.com/rss/search?q=Tanzania+football+OR+Simba+OR+Yanga&hl=sw&gl=TZ&ceid=TZ:sw',
    ];
  } else if (['tech', 'teknolojia', 'technology'].includes(lower)) {
    heading = '💻 Habari za Teknolojia';
    urls = [
      'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-US&gl=US&ceid=US:en',
    ];
  } else if (['business', 'biashara', 'uchumi'].includes(lower)) {
    heading = '💼 Habari za Biashara & Uchumi';
    urls = [
      'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-TZ&gl=TZ&ceid=TZ:en',
    ];
  } else {
    heading = `🔎 Habari: ${input}`;
    const q = encodeURIComponent(input);
    urls = [
      `https://news.google.com/rss/search?q=${q}&hl=sw&gl=TZ&ceid=TZ:sw`,
      `https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`,
    ];
  }

  let items = [];
  for (const url of urls) {
    try {
      const fetched = await fetchRss(url);
      if (fetched.length > 0) {
        items = fetched;
        break;
      }
    } catch {}
  }

  if (!items.length) {
    return { ok: false, error: `Hakuna habari zilizopatikana kwa *"${input || 'Tanzania'}"* sasa hivi. Jaribu tena baadaye.` };
  }

  const lines = [`📰 *${heading}*`, '━━━━━━━━━━━━━━━━━━'];
  items.forEach((item, i) => {
    lines.push(
      `\n*${i + 1}. ${item.title}*` +
      `\n   📌 Chanzo: _${item.source}_${item.timeLabel ? ` · ${item.timeLabel}` : ''}`
    );
  });

  lines.push(
    '',
    '💡 *Chaguo zaidi:* `.news tz` · `.news world` · `.news sports` · `.news tech` · `.news business` · `.news <mada/nchi>`'
  );

  return { ok: true, count: items.length, text: lines.join('\n') };
}

module.exports = {
  getWeatherReport,
  getNewsReport,
  parseRssItems,
};
