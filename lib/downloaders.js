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
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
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

    const postMatch =
      html.match(/<h[23][^>]*class="[^"]*(?:entry-title|post-title)[^"]*"[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>/i) ||
      html.match(/<article[^>]*>[\s\S]{0,600}?<a[^>]+href="(https?:\/\/djmwanga\.com\/\d{4}\/\d{2}\/[^"]+)"[^>]*>/i) ||
      html.match(/href="(https?:\/\/djmwanga\.com\/\d{4}\/\d{2}\/[^"]+)"/i);

    if (!postMatch) return null;
    const postUrl = decodeHtmlEntities(postMatch[1]);
    const postTitle = decodeHtmlEntities(postMatch[2] || cleanQuery).trim();

    const checkPost = validateExternalUrl(postUrl);
    if (!checkPost.valid) return null;

    const pageResp = await axios.get(checkPost.url, {
      timeout: 12000,
      maxRedirects: 3,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
    });
    const pageHtml = String(pageResp.data || '');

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
          title: sanitizeFileName(postTitle, cleanQuery),
          pageUrl: checkPost.url,
          mp3Url: dl.url,
          buffer: dl.buffer,
          mimetype: 'audio/mpeg',
          source: 'djmwanga',
        };
      }
    }

    if (candidates[0]) {
      const checkMp3 = validateExternalUrl(candidates[0]);
      if (checkMp3.valid) {
        return {
          title: sanitizeFileName(postTitle, cleanQuery),
          pageUrl: checkPost.url,
          mp3Url: checkMp3.url,
          buffer: null,
          mimetype: 'audio/mpeg',
          source: 'djmwanga',
        };
      }
    }

    return null;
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

function extractTiktokVideoUrl(data) {
  if (!data || typeof data !== 'object') return null;
  const r = data.result || data;
  const candidates = [
    r.nowatermark,
    r.video?.playAddr?.[0],
    r.video?.playAddr,
    r.video?.downloadAddr?.[0],
    r.video?.downloadAddr,
    r.video?.noWatermark,
    r.play,
    r.wmplay,
    r.watermark,
    r.videoSD,
    r.videoHD,
  ];
  for (const item of candidates) {
    const url = typeof item === 'string' ? item.trim() : '';
    if (/^https?:\/\//i.test(url)) {
      return {
        url,
        description: r.description || r.desc || 'TikTok Video',
        author: r.author?.nickname || r.author?.username || '',
      };
    }
  }
  return null;
}

module.exports = {
  searchDjMwangaFirstAudio,
  resolveAndDownloadMp3,
  resolveAndDownloadMp4,
  downloadDirectMediaBuffer,
  buildGoogleSearchUrl,
  extractTiktokVideoUrl,
};
