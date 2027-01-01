const axios = require('axios');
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

    // Extract the FIRST article/post URL from DJ Mwanga search results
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

    // Find the FIRST direct .mp3 URL inside the post
    const mp3Match =
      pageHtml.match(/href="(https?:\/\/[^"]+\.mp3(?:\?[^"]*)?)"/i) ||
      pageHtml.match(/src="(https?:\/\/[^"]+\.mp3(?:\?[^"]*)?)"/i) ||
      pageHtml.match(/(https?:\/\/[^\s"'<>]+\.mp3(?:\?[^\s"'<>]*)?)/i);

    if (!mp3Match) {
      return { title: postTitle, pageUrl: checkPost.url, mp3Url: '', buffer: null, source: 'djmwanga' };
    }

    const mp3Url = decodeHtmlEntities(mp3Match[1]);
    const checkMp3 = validateExternalUrl(mp3Url);
    if (!checkMp3.valid) {
      return { title: postTitle, pageUrl: checkPost.url, mp3Url: '', buffer: null, source: 'djmwanga' };
    }

    try {
      const audioResp = await axios.get(checkMp3.url, {
        responseType: 'arraybuffer',
        timeout: 25000,
        maxContentLength: 16 * 1024 * 1024,
        maxRedirects: 4,
        headers: { 'User-Agent': USER_AGENT, Referer: checkPost.url },
      });
      const buf = Buffer.from(audioResp.data);
      if (buf.length > 8192) {
        return { title: postTitle, pageUrl: checkPost.url, mp3Url: checkMp3.url, buffer: buf, source: 'djmwanga' };
      }
    } catch {
      // Return direct mp3 URL so caller can attempt URL send or fallback link
    }

    return { title: postTitle, pageUrl: checkPost.url, mp3Url: checkMp3.url, buffer: null, source: 'djmwanga' };
  } catch {
    return null;
  }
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
  buildGoogleSearchUrl,
  extractTiktokVideoUrl,
};
