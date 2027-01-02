const axios = require('axios');
const yts = require('yt-search');
const ytdl = require('@distube/ytdl-core');
const { Downloader: Tiktok } = require('@tobyg74/tiktok-api-dl');
const { validateExternalUrl } = require('./security');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&#038;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCharCode(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCharCode(n) : '';
    });
}

function buildGoogleSearchUrl(query) {
  return `https://www.google.com/search?q=${encodeURIComponent(String(query || '').trim() + ' mp3 download')}`;
}

function isYoutubeUrl(raw) {
  return /^https?:\/\/(www\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//i.test(String(raw || '').trim());
}

function isTiktokUrl(raw) {
  return /^https?:\/\/(www\.|vm\.|vt\.)?tiktok\.com\//i.test(String(raw || '').trim());
}

function sanitizeFileName(name, fallback = 'tanza-media') {
  const clean = String(name || fallback)
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return clean || fallback;
}

async function downloadDirectMediaBuffer(url, maxBytes = 24 * 1024 * 1024, referer = '') {
  const check = validateExternalUrl(url);
  if (!check.valid) return null;
  try {
    const headers = { 'User-Agent': USER_AGENT };
    if (referer) headers.Referer = referer;
    const resp = await axios.get(check.url, {
      responseType: 'arraybuffer',
      timeout: 35000,
      maxContentLength: maxBytes,
      maxRedirects: 5,
      headers,
    });
    const buf = Buffer.from(resp.data);
    if (buf.length < 4096) return null;
    const contentType = String(resp.headers['content-type'] || '').toLowerCase();
    // Reject HTML error pages disguised as downloads
    if (contentType.includes('text/html') || contentType.includes('application/json')) return null;
    return { buffer: buf, contentType, url: check.url };
  } catch {
    return null;
  }
}

async function searchDjMwangaFirstAudio(query) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return null;

  const searchUrl = `https://djmwanga.com/?s=${encodeURIComponent(cleanQuery)}`;
  try {
    const searchResp = await axios.get(searchUrl, {
      timeout: 12000,
      maxRedirects: 3,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
    });
    const html = String(searchResp.data || '');

    // Collect up to 6 distinct post candidates from DjMwanga search results,
    // prioritizing AUDIO posts ahead of VIDEO/visualizer posts.
    const seenUrls = new Set();
    const audioPosts = [];
    const otherPosts = [];
    const anchorMatches = [...html.matchAll(/<a[^>]+href="(https?:\/\/djmwanga\.com\/\d{4}\/\d{2}\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    for (const m of anchorMatches) {
      const candidateUrl = decodeHtmlEntities(m[1]);
      if (seenUrls.has(candidateUrl)) continue;
      const rawText = decodeHtmlEntities(String(m[2] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (rawText.length < 4 || /^(download|read more|comment|audio)$/i.test(rawText)) continue;
      seenUrls.add(candidateUrl);
      const isAudioPost = /\baudio\b/i.test(rawText);
      const isVideoPost = /\b(?:video|visualizer|lyric video)\b/i.test(rawText) && !isAudioPost;
      const title = rawText
        .replace(/^(?:AUDIO|VIDEO)\s*\|\s*/i, '')
        .replace(/\s*\|\s*Download\s*$/i, '')
        .trim();
      const item = { url: candidateUrl, title: title || cleanQuery };
      if (isAudioPost) audioPosts.push(item);
      else if (!isVideoPost) otherPosts.push(item);
      else otherPosts.push(item);
    }

    // Fallback if anchors had no text labels
    if (audioPosts.length === 0 && otherPosts.length === 0) {
      for (const m of anchorMatches) {
        const candidateUrl = decodeHtmlEntities(m[1]);
        if (seenUrls.has(candidateUrl)) continue;
        seenUrls.add(candidateUrl);
        const slug = candidateUrl.split('/').pop()?.replace(/\.html$/i, '').replace(/[-_]+/g, ' ') || cleanQuery;
        otherPosts.push({ url: candidateUrl, title: slug.replace(/\b\w/g, (c) => c.toUpperCase()) });
        if (otherPosts.length >= 4) break;
      }
    }

    const postsToTry = [...audioPosts, ...otherPosts].slice(0, 5);
    if (!postsToTry.length) return null;

    let fallbackUrlResult = null;
    for (const post of postsToTry) {
      const checkPost = validateExternalUrl(post.url);
      if (!checkPost.valid) continue;

      let pageHtml = '';
      try {
        const pageResp = await axios.get(checkPost.url, {
          timeout: 12000,
          maxRedirects: 3,
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
        });
        pageHtml = String(pageResp.data || '');
      } catch {
        continue;
      }

      const candidates = [];
      const patterns = [
        /<source[^>]+src="(https?:\/\/[^"]+\.mp3(?:\?[^"]*)?)"/gi,
        /href="(https?:\/\/[^"]+\.mp3(?:\?[^"]*)?)"/gi,
        /data-(?:url|src|href)="(https?:\/\/[^"]+\.mp3(?:\?[^"]*)?)"/gi,
        /(https?:\/\/[^\s"'<>]+\.mp3(?:\?[^\s"'<>]*)?)/gi,
      ];
      for (const re of patterns) {
        let match;
        while ((match = re.exec(pageHtml)) !== null) {
          const found = decodeHtmlEntities(match[1]);
          if (!candidates.includes(found)) candidates.push(found);
          if (candidates.length >= 4) break;
        }
      }

      for (const mp3Url of candidates) {
        const dl = await downloadDirectMediaBuffer(mp3Url, 20 * 1024 * 1024, checkPost.url);
        if (dl?.buffer) {
          return {
            title: sanitizeFileName(post.title, cleanQuery),
            pageUrl: checkPost.url,
            mp3Url: dl.url,
            buffer: dl.buffer,
            mimetype: 'audio/mpeg',
            source: 'djmwanga',
          };
        }
      }

      if (!fallbackUrlResult && candidates[0]) {
        const checkMp3 = validateExternalUrl(candidates[0]);
        if (checkMp3.valid) {
          fallbackUrlResult = {
            title: sanitizeFileName(post.title, cleanQuery),
            pageUrl: checkPost.url,
            mp3Url: checkMp3.url,
            buffer: null,
            mimetype: 'audio/mpeg',
            source: 'djmwanga',
          };
        }
      }
    }

    return fallbackUrlResult;
  } catch {
    return null;
  }
}

async function streamToBuffer(stream, maxBytes = 26 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { stream.destroy(); } catch {}
      reject(new Error('Download timeout'));
    }, 45000);

    stream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        clearTimeout(timer);
        try { stream.destroy(); } catch {}
        reject(new Error('Faili ni kubwa mno (max 26 MB).'));
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
    stream.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function downloadYoutubeAudioBuffer(url) {
  const attempts = [
    { filter: 'audioonly', quality: 'highestaudio' },
    { filter: 'audioonly', quality: 'lowestaudio' },
  ];
  for (const opts of attempts) {
    try {
      const stream = ytdl(url, {
        ...opts,
        requestOptions: { headers: { 'User-Agent': USER_AGENT } },
      });
      const buf = await streamToBuffer(stream, 20 * 1024 * 1024);
      if (buf.length > 8192) {
        return { buffer: buf, mimetype: 'audio/mpeg' };
      }
    } catch {}
  }
  return null;
}

async function downloadYoutubeVideoBuffer(url) {
  try {
    const info = await ytdl.getInfo(url, {
      requestOptions: { headers: { 'User-Agent': USER_AGENT } },
    });
    const muxedMp4 = (info.formats || [])
      .filter((f) => f.hasAudio && f.hasVideo && (f.container === 'mp4' || String(f.mimeType || '').includes('mp4')))
      .sort((a, b) => (Number(a.height) || 360) - (Number(b.height) || 360));

    const chosen =
      muxedMp4.find((f) => Number(f.height) >= 360 && Number(f.height) <= 480) ||
      muxedMp4[0];

    if (chosen) {
      const stream = ytdl.downloadFromInfo(info, { format: chosen });
      const buf = await streamToBuffer(stream, 28 * 1024 * 1024);
      if (buf.length > 8192) {
        return { buffer: buf, mimetype: 'video/mp4', title: sanitizeFileName(info.videoDetails?.title) };
      }
    }
  } catch {}

  try {
    const stream = ytdl(url, {
      filter: 'audioandvideo',
      quality: 'lowest',
      requestOptions: { headers: { 'User-Agent': USER_AGENT } },
    });
    const buf = await streamToBuffer(stream, 28 * 1024 * 1024);
    if (buf.length > 8192) {
      return { buffer: buf, mimetype: 'video/mp4', title: 'tanza-video' };
    }
  } catch {}

  return null;
}

async function resolveAndDownloadMp3(query) {
  const clean = String(query || '').trim();
  if (!clean) return null;

  // 1. Direct MP3 URL
  if (/^https?:\/\/.+\.mp3(\?.*)?$/i.test(clean)) {
    const dl = await downloadDirectMediaBuffer(clean, 20 * 1024 * 1024);
    if (dl?.buffer) {
      return { title: 'audio', buffer: dl.buffer, mimetype: 'audio/mpeg', url: dl.url, source: 'direct' };
    }
  }

  // 2. Direct YouTube URL -> MP3
  if (isYoutubeUrl(clean)) {
    const yt = await downloadYoutubeAudioBuffer(clean);
    if (yt?.buffer) {
      let title = 'youtube-audio';
      try {
        const info = await ytdl.getBasicInfo(clean);
        title = sanitizeFileName(info.videoDetails?.title, title);
      } catch {}
      return { title, buffer: yt.buffer, mimetype: yt.mimetype, source: 'youtube' };
    }
  }

  // 3. DJ Mwanga first (single best audio)
  const dj = await searchDjMwangaFirstAudio(clean);
  if (dj?.buffer) return dj;

  // 4. YouTube search -> single best audio buffer
  try {
    const search = await yts(clean);
    const video = search.videos?.[0];
    if (video?.url) {
      const yt = await downloadYoutubeAudioBuffer(video.url);
      if (yt?.buffer) {
        return {
          title: sanitizeFileName(video.title, clean),
          duration: video.timestamp || '',
          buffer: yt.buffer,
          mimetype: yt.mimetype,
          source: 'youtube',
        };
      }
    }
  } catch {}

  // 5. Fallback to DJ Mwanga direct MP3 URL only if it truly ends in .mp3
  if (dj?.mp3Url) {
    return dj;
  }

  return null;
}

function isFacebookUrl(raw) {
  return /^https?:\/\/(www\.|m\.|web\.|mbasic\.)?(facebook\.com|fb\.watch|fb\.gg)\//i.test(String(raw || '').trim());
}

function isInstagramUrl(raw) {
  return /^https?:\/\/(www\.|m\.)?instagram\.com\/(reel|reels|p|tv|share)\//i.test(String(raw || '').trim());
}

function isTwitterUrl(raw) {
  return /^https?:\/\/(www\.|mobile\.)?(twitter\.com|x\.com)\//i.test(String(raw || '').trim());
}

function unescapeJsonUrl(raw) {
  return String(raw || '')
    .replace(/\\u0025/gi, '%')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/&amp;/g, '&')
    .trim();
}

function extractFirstMatchingUrl(html, patterns) {
  const seen = [];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(html)) !== null) {
      const candidate = unescapeJsonUrl(decodeHtmlEntities(match[1] || ''));
      if (/^https?:\/\//i.test(candidate) && !seen.includes(candidate)) {
        seen.push(candidate);
      }
      if (seen.length >= 6) return seen;
    }
  }
  return seen;
}

async function resolveFacebookVideo(rawUrl) {
  const check = validateExternalUrl(rawUrl);
  if (!check.valid) return null;

  const fbHeaders = {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-Mode': 'navigate',
  };

  // Tier 1: Direct Facebook HTML / Reel metadata extraction (follows fb.watch / share redirects)
  try {
    const resp = await axios.get(check.url, {
      timeout: 15000,
      maxRedirects: 6,
      headers: fbHeaders,
    });
    const html = String(resp.data || '');
    const titleMatch =
      html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i) ||
      html.match(/<title>([^<]+)<\/title>/i);
    const title = sanitizeFileName(decodeHtmlEntities(titleMatch?.[1] || 'Facebook Video'), 'facebook-video');

    const candidates = extractFirstMatchingUrl(html, [
      /"browser_native_hd_url"\s*:\s*"([^"]+)"/gi,
      /"playable_url_quality_hd"\s*:\s*"([^"]+)"/gi,
      /"hd_src"\s*:\s*"([^"]+)"/gi,
      /"browser_native_sd_url"\s*:\s*"([^"]+)"/gi,
      /"playable_url"\s*:\s*"([^"]+)"/gi,
      /"sd_src"\s*:\s*"([^"]+)"/gi,
      /<meta[^>]+property="og:video:secure_url"[^>]+content="([^"]+)"/gi,
      /<meta[^>]+property="og:video"[^>]+content="([^"]+)"/gi,
    ]);

    for (const videoUrl of candidates) {
      const dl = await downloadDirectMediaBuffer(videoUrl, 28 * 1024 * 1024, 'https://www.facebook.com/');
      if (dl?.buffer) {
        return {
          title,
          buffer: dl.buffer,
          videoUrl: dl.url,
          mimetype: 'video/mp4',
          source: 'facebook',
        };
      }
    }
    if (candidates[0]) {
      const safeVid = validateExternalUrl(candidates[0]);
      if (safeVid.valid) {
        return { title, buffer: null, videoUrl: safeVid.url, mimetype: 'video/mp4', source: 'facebook' };
      }
    }
  } catch {}

  // Tier 2: fdown.net HTML extraction fallback
  try {
    const form = new URLSearchParams({ URLz: check.url });
    const fdownResp = await axios.post('https://fdown.net/download.php', form.toString(), {
      timeout: 18000,
      maxRedirects: 4,
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://fdown.net',
        Referer: 'https://fdown.net/',
      },
    });
    const fhtml = String(fdownResp.data || '');
    const titleMatch = fhtml.match(/class="lib-row lib-header"[^>]*>([^<]+)</i);
    const title = sanitizeFileName(decodeHtmlEntities(titleMatch?.[1] || 'Facebook Video'), 'facebook-video');
    const links = extractFirstMatchingUrl(fhtml, [
      /id="hdlink"[^>]+href="([^"]+)"/gi,
      /id="sdlink"[^>]+href="([^"]+)"/gi,
      /href="(https?:\/\/[^"]+\.fbcdn\.net\/[^"]+)"/gi,
    ]);
    for (const videoUrl of links) {
      const dl = await downloadDirectMediaBuffer(videoUrl, 28 * 1024 * 1024, 'https://fdown.net/');
      if (dl?.buffer) {
        return { title, buffer: dl.buffer, videoUrl: dl.url, mimetype: 'video/mp4', source: 'facebook' };
      }
    }
    if (links[0]) {
      const safeVid = validateExternalUrl(links[0]);
      if (safeVid.valid) {
        return { title, buffer: null, videoUrl: safeVid.url, mimetype: 'video/mp4', source: 'facebook' };
      }
    }
  } catch {}

  return null;
}

async function resolveInstagramVideo(rawUrl) {
  const check = validateExternalUrl(rawUrl);
  if (!check.valid) return null;

  const codeMatch = check.url.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  const urlsToTry = [check.url];
  if (codeMatch?.[1]) {
    urlsToTry.push(`https://www.instagram.com/reel/${codeMatch[1]}/embed/captioned/`);
    urlsToTry.push(`https://www.instagram.com/p/${codeMatch[1]}/embed/captioned/`);
  }

  for (const target of urlsToTry) {
    const safeTarget = validateExternalUrl(target);
    if (!safeTarget.valid) continue;
    try {
      const resp = await axios.get(safeTarget.url, {
        timeout: 15000,
        maxRedirects: 5,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      const html = String(resp.data || '');
      const titleMatch = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
      const title = sanitizeFileName(decodeHtmlEntities(titleMatch?.[1] || 'Instagram Video'), 'instagram-video');
      const candidates = extractFirstMatchingUrl(html, [
        /"video_url"\s*:\s*"([^"]+)"/gi,
        /<meta[^>]+property="og:video:secure_url"[^>]+content="([^"]+)"/gi,
        /<meta[^>]+property="og:video"[^>]+content="([^"]+)"/gi,
        /<video[^>]+src="([^"]+)"/gi,
      ]);
      for (const videoUrl of candidates) {
        const dl = await downloadDirectMediaBuffer(videoUrl, 28 * 1024 * 1024, 'https://www.instagram.com/');
        if (dl?.buffer) {
          return { title, buffer: dl.buffer, videoUrl: dl.url, mimetype: 'video/mp4', source: 'instagram' };
        }
      }
      if (candidates[0]) {
        const safeVid = validateExternalUrl(candidates[0]);
        if (safeVid.valid) {
          return { title, buffer: null, videoUrl: safeVid.url, mimetype: 'video/mp4', source: 'instagram' };
        }
      }
    } catch {}
  }
  return null;
}

async function resolveTwitterVideo(rawUrl) {
  const check = validateExternalUrl(rawUrl);
  if (!check.valid) return null;

  const statusMatch = check.url.match(/(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/i);
  if (!statusMatch) return null;
  const user = encodeURIComponent(statusMatch[1]);
  const statusId = statusMatch[2];

  const apiUrls = [
    `https://api.fxtwitter.com/${user}/status/${statusId}`,
    `https://api.vxtwitter.com/${user}/status/${statusId}`,
  ];

  for (const apiUrl of apiUrls) {
    try {
      const resp = await axios.get(apiUrl, {
        timeout: 12000,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      });
      const data = resp.data || {};
      const videoUrl =
        data?.tweet?.media?.videos?.[0]?.url ||
        data?.media_extended?.find?.((m) => m.type === 'video' || m.type === 'gif')?.url ||
        '';
      if (!videoUrl) continue;
      const title = sanitizeFileName(data?.tweet?.text || data?.text || 'X Video', 'x-video');
      const dl = await downloadDirectMediaBuffer(videoUrl, 28 * 1024 * 1024);
      if (dl?.buffer) {
        return { title, buffer: dl.buffer, videoUrl: dl.url, mimetype: 'video/mp4', source: 'twitter' };
      }
      const safeVid = validateExternalUrl(videoUrl);
      if (safeVid.valid) {
        return { title, buffer: null, videoUrl: safeVid.url, mimetype: 'video/mp4', source: 'twitter' };
      }
    } catch {}
  }
  return null;
}

async function resolveSocialVideo(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return null;
  if (isFacebookUrl(clean)) return resolveFacebookVideo(clean);
  if (isInstagramUrl(clean)) return resolveInstagramVideo(clean);
  if (isTwitterUrl(clean)) return resolveTwitterVideo(clean);
  if (isTiktokUrl(clean)) return resolveAndDownloadMp4(clean);
  if (isYoutubeUrl(clean)) return resolveAndDownloadMp4(clean);
  if (/^https?:\/\/.+\.mp4(\?.*)?$/i.test(clean)) return resolveAndDownloadMp4(clean);
  return null;
}

async function resolveAndDownloadMp4(query) {
  const clean = String(query || '').trim();
  if (!clean) return null;

  // 1. Direct MP4 URL
  if (/^https?:\/\/.+\.mp4(\?.*)?$/i.test(clean)) {
    const dl = await downloadDirectMediaBuffer(clean, 28 * 1024 * 1024);
    if (dl?.buffer) {
      return { title: 'video', buffer: dl.buffer, mimetype: 'video/mp4', url: dl.url, source: 'direct' };
    }
  }

  // 1b. Facebook / Instagram / Twitter(X) URLs
  if (isFacebookUrl(clean)) {
    const fb = await resolveFacebookVideo(clean);
    if (fb) return fb;
  }
  if (isInstagramUrl(clean)) {
    const ig = await resolveInstagramVideo(clean);
    if (ig) return ig;
  }
  if (isTwitterUrl(clean)) {
    const tw = await resolveTwitterVideo(clean);
    if (tw) return tw;
  }

  // 2. TikTok URL -> download MP4 buffer
  if (isTiktokUrl(clean)) {
    try {
      const data = await Tiktok(clean);
      const picked = extractTiktokVideoUrl(data);
      if (picked?.url) {
        const dl = await downloadDirectMediaBuffer(picked.url, 28 * 1024 * 1024);
        if (dl?.buffer) {
          return {
            title: sanitizeFileName(picked.description, 'tiktok-video'),
            buffer: dl.buffer,
            mimetype: 'video/mp4',
            source: 'tiktok',
          };
        }
        return {
          title: sanitizeFileName(picked.description, 'tiktok-video'),
          buffer: null,
          videoUrl: picked.url,
          mimetype: 'video/mp4',
          source: 'tiktok',
        };
      }
    } catch {}
  }

  // 3. Direct YouTube URL -> MP4 buffer
  if (isYoutubeUrl(clean)) {
    const yt = await downloadYoutubeVideoBuffer(clean);
    if (yt?.buffer) {
      return { title: yt.title, buffer: yt.buffer, mimetype: 'video/mp4', source: 'youtube' };
    }
    return null;
  }

  // 4. YouTube search -> single best MP4 video buffer
  try {
    const search = await yts(clean);
    const video = search.videos?.[0];
    if (video?.url) {
      const yt = await downloadYoutubeVideoBuffer(video.url);
      if (yt?.buffer) {
        return {
          title: sanitizeFileName(video.title, clean),
          duration: video.timestamp || '',
          buffer: yt.buffer,
          mimetype: 'video/mp4',
          source: 'youtube',
        };
      }
    }
  } catch {}

  return null;
}

async function fetchTikWmVideo(targetUrl) {
  try {
    const body = new URLSearchParams({ url: targetUrl, hd: '1' }).toString();
    const resp = await axios.post('https://www.tikwm.com/api/', body, {
      timeout: 18000,
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        Referer: 'https://www.tikwm.com/',
      },
    });
    const payload = resp.data;
    if (!payload || payload.code !== 0 || !payload.data) return null;
    const d = payload.data;
    const toAbs = (u) => {
      const s = String(u || '').trim();
      if (!s) return '';
      if (/^https?:\/\//i.test(s)) return s;
      if (s.startsWith('/')) return `https://www.tikwm.com${s}`;
      return '';
    };
    const candidates = [toAbs(d.play), toAbs(d.hdplay), toAbs(d.wmplay)].filter(Boolean);
    const title = sanitizeFileName(d.title || 'TikTok Video', 'tiktok-video');
    const author = d.author?.unique_id || d.author?.nickname || '';
    for (const videoUrl of candidates) {
      const dl = await downloadDirectMediaBuffer(videoUrl, 28 * 1024 * 1024, 'https://www.tikwm.com/');
      if (dl?.buffer) {
        return {
          title,
          author,
          description: String(d.title || 'TikTok Video').slice(0, 300),
          buffer: dl.buffer,
          videoUrl: dl.url,
          mimetype: 'video/mp4',
          source: 'tiktok',
        };
      }
    }
    if (candidates[0]) {
      const safeVid = validateExternalUrl(candidates[0]);
      if (safeVid.valid) {
        return {
          title,
          author,
          description: String(d.title || 'TikTok Video').slice(0, 300),
          buffer: null,
          videoUrl: safeVid.url,
          mimetype: 'video/mp4',
          source: 'tiktok',
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveShortTiktokUrl(rawUrl) {
  const check = validateExternalUrl(rawUrl);
  if (!check.valid) return rawUrl;
  if (!/(vm\.|vt\.)tiktok\.com/i.test(check.url)) return check.url;
  try {
    const resp = await axios.get(check.url, {
      timeout: 12000,
      maxRedirects: 6,
      headers: { 'User-Agent': USER_AGENT },
    });
    const finalUrl = resp?.request?.res?.responseUrl || check.url;
    return finalUrl;
  } catch (err) {
    return err?.request?.res?.responseUrl || check.url;
  }
}

async function resolveTikTokVideo(rawUrl) {
  const clean = String(rawUrl || '').trim();
  const check = validateExternalUrl(clean);
  if (!check.valid) return null;

  // Tier 1: Direct tikwm.com API (returns watermark-free MP4 reliably)
  const direct = await fetchTikWmVideo(check.url);
  if (direct?.buffer) return direct;

  // Tier 2: Expand vm/vt short links and retry tikwm.com
  const expanded = await resolveShortTiktokUrl(check.url);
  if (expanded && expanded !== check.url) {
    const viaExpanded = await fetchTikWmVideo(expanded);
    if (viaExpanded?.buffer) return viaExpanded;
  }

  // Tier 3: @tobyg74/tiktok-api-dl (v1, v2, v3) with real buffer download
  for (const version of ['v1', 'v2', 'v3']) {
    try {
      const data = await Tiktok(expanded || check.url, { version });
      const picked = extractTiktokVideoUrl(data);
      if (!picked?.url) continue;
      const dl = await downloadDirectMediaBuffer(picked.url, 28 * 1024 * 1024, 'https://www.tiktok.com/');
      if (dl?.buffer) {
        return {
          title: sanitizeFileName(picked.description, 'tiktok-video'),
          author: picked.author || '',
          description: String(picked.description || 'TikTok Video').slice(0, 300),
          buffer: dl.buffer,
          videoUrl: dl.url,
          mimetype: 'video/mp4',
          source: 'tiktok',
        };
      }
      if (!direct?.videoUrl) {
        const safeVid = validateExternalUrl(picked.url);
        if (safeVid.valid) {
          return {
            title: sanitizeFileName(picked.description, 'tiktok-video'),
            author: picked.author || '',
            description: String(picked.description || 'TikTok Video').slice(0, 300),
            buffer: null,
            videoUrl: safeVid.url,
            mimetype: 'video/mp4',
            source: 'tiktok',
          };
        }
      }
    } catch {}
  }

  return direct || null;
}

function extractTiktokVideoUrl(data) {
  if (!data || typeof data !== 'object') return null;
  const r = data.result || data;
  const rawList = [
    r.nowatermark,
    Array.isArray(r.video?.playAddr) ? r.video.playAddr[0] : r.video?.playAddr,
    Array.isArray(r.video?.downloadAddr) ? r.video.downloadAddr[0] : r.video?.downloadAddr,
    r.video?.noWatermark,
    r.videoHD,
    r.videoSD,
    r.play,
    r.wmplay,
    r.watermark,
  ];
  for (const item of rawList) {
    const url = typeof item === 'string' ? item.trim() : '';
    if (/^https?:\/\//i.test(url)) {
      return {
        url,
        description: r.description || r.desc || 'TikTok Video',
        author: r.author?.nickname || r.author?.username || r.author?.unique_id || '',
      };
    }
  }
  return null;
}

module.exports = {
  searchDjMwangaFirstAudio,
  resolveAndDownloadMp3,
  resolveAndDownloadMp4,
  resolveTikTokVideo,
  resolveFacebookVideo,
  resolveInstagramVideo,
  resolveTwitterVideo,
  resolveSocialVideo,
  isFacebookUrl,
  isInstagramUrl,
  isTwitterUrl,
  downloadDirectMediaBuffer,
  buildGoogleSearchUrl,
  extractTiktokVideoUrl,
};
