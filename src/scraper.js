const cheerio = require('cheerio');

const BASE_URL = (process.env.SOURCE_BASE || 'https://hdrezka.film').replace(/\/+$/, '');
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Simple in-memory TTL cache to keep responses fast and reduce requests to source
const cache = new Map();
function getCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.exp) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}
function setCache(key, data, ttlMs = 5 * 60 * 1000) {
  if (cache.size > 200) {
    const firstKey = cache.keys().next().value;
    cache.delete(firstKey);
  }
  cache.set(key, { data, exp: Date.now() + ttlMs });
}

function absolutize(url, base = BASE_URL) {
  if (!url) return '';
  if (url.startsWith('//')) return 'https:' + url;
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  return base + (url.startsWith('/') ? '' : '/') + url;
}

function normalizeSourceUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(absolutize(url));
    if (/(^|\.)hdrezka\.(inc|film|ag|co|me)$/i.test(parsed.hostname)) {
      return `${BASE_URL}${parsed.pathname}${parsed.search}`;
    }
    return parsed.href;
  } catch {
    return absolutize(url);
  }
}

async function fetchHtml(url, referer = BASE_URL + '/', retries = 2) {
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
    'Cache-Control': 'no-cache',
    'Pragma': 'no-cache',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'same-origin',
    'Referer': referer,
  };

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) return res.text();
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
      // Retry only on transient server/rate errors
      if (![429, 502, 503, 504].includes(res.status) || attempt === retries) {
        throw lastErr;
      }
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    } catch (err) {
      lastErr = err;
      if (attempt === retries) throw lastErr;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function parseRssFeed(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const items = [];

  $('item').each((_, el) => {
    const $el = $(el);
    const title = $el.find('title').first().text().trim();
    const rawLink = $el.find('link').first().text().trim() || $el.find('guid').first().text().trim();
    const url = normalizeSourceUrl(rawLink);
    const catText = $el.find('category').first().text().trim();
    const yearMatch = catText.match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? yearMatch[0] : '';
    const idMatch = url.match(/\/(\d+)-/);
    const id = idMatch ? idMatch[1] : '';

    let type = 'Фильм';
    if (/сериал/i.test(catText)) type = 'Сериал';
    else if (/мульт/i.test(catText)) type = 'Мультфильм';
    else if (/аниме/i.test(catText)) type = 'Аниме';

    if (url && title) {
      items.push({
        id,
        title,
        url,
        poster: '',
        type,
        misc: catText,
        year,
      });
    }
  });

  return { items, hasNext: false, source: 'rss' };
}

function parseListPage(html) {
  const $ = cheerio.load(html);
  const items = [];

  $('.postItem').each((_, el) => {
    const $el = $(el);
    const id = $el.attr('data-id') || '';
    const linkEl = $el.find('.postTitle a').first();
    const url = absolutize(linkEl.attr('href') || $el.find('.postItem-cover').attr('data-link') || '');
    const title = linkEl.text().trim() || $el.find('img.poster').attr('alt')?.trim() || '';
    const imgEl = $el.find('img.poster').first();
    const rawPoster = imgEl.attr('data-src') || imgEl.attr('src') || '';
    const poster = rawPoster.startsWith('data:') ? '' : absolutize(rawPoster);
    const type = $el.find('.entity').first().text().trim() || 'Фильм';
    const misc = $el.find('.misc').first().text().trim() || '';
    const yearMatch = misc.match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? yearMatch[0] : '';

    if (url && title) {
      items.push({ id, title, url, poster, type, misc, year });
    }
  });

  // Check if next page exists
  const hasNext =
    $('.pagination a:contains("→"), .b-navigation a.next, a[rel="next"]').length > 0 ||
    $('.b-navigation__next').length > 0 ||
    $('.nav_ext').length > 0 ||
    items.length >= 16;

  return { items, hasNext };
}

/**
 * Fetch movies list from category (default: 'new' => /new/)
 */
async function getMovies({ category = 'new', page = 1 } = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const categoryPaths = {
    new: '/new/',
    filmy: '/filmy/',
    serialy: '/serialy/',
    multfilmy: '/multfilmy/',
    anime: '/anime/',
  };
  const basePath = categoryPaths[category] || '/new/';
  const targetUrl =
    safePage === 1 ? `${BASE_URL}${basePath}` : `${BASE_URL}${basePath}page/${safePage}/`;

  const cacheKey = `list:${category}:${safePage}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  try {
    const html = await fetchHtml(targetUrl);
    const result = {
      category,
      page: safePage,
      ...parseListPage(html),
    };
    setCache(cacheKey, result, 5 * 60 * 1000);
    return result;
  } catch (err) {
    // Fallback to RSS feed when HTML returns 403/503 (e.g. Cloudflare datacenter rate-limit)
    if (safePage === 1 && /HTTP (403|503|429)/.test(err.message)) {
      console.warn(`[scraper] HTML blocked (${err.message}), trying RSS fallback...`);
      try {
        const rssUrl = `${BASE_URL}${basePath}rss.xml`;
        const rssXml = await fetchHtml(rssUrl);
        const rssResult = {
          category,
          page: 1,
          ...parseRssFeed(rssXml),
        };
        if (rssResult.items.length > 0) {
          setCache(cacheKey, rssResult, 5 * 60 * 1000);
          return rssResult;
        }
      } catch (rssErr) {
        console.warn('[scraper] RSS fallback also failed:', rssErr.message);
      }
      throw new Error(
        `hdrezka.film server IP ni vaqtincha blokladi (${err.message}). Render’ning bepul serveri (Cloudflare) cheklangan bo‘lishi mumkin.`
      );
    }
    throw err;
  }
}

/**
 * Search movies on hdrezka.film
 */
async function searchMovies(query, page = 1) {
  const q = String(query || '').trim();
  if (!q) return { query: '', page: 1, items: [], hasNext: false };

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const cacheKey = `search:${q.toLowerCase()}:${safePage}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    do: 'search',
    subaction: 'search',
    story: q,
    search_start: String(safePage),
    full_search: '0',
    result_from: String((safePage - 1) * 16 + 1),
  });
  const url = `${BASE_URL}/index.php?${params.toString()}`;
  const html = await fetchHtml(url);
  const result = {
    query: q,
    page: safePage,
    ...parseListPage(html),
  };
  setCache(cacheKey, result, 3 * 60 * 1000);
  return result;
}

/**
 * Extract direct HLS stream info from api.datavex.ws embed page
 */
async function extractDatavexStream(embedUrl) {
  try {
    const html = await fetchHtml(embedUrl, BASE_URL + '/');
    const hlsMatch = html.match(/hls\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
    if (!hlsMatch) return null;

    const hlsUrl = hlsMatch[1].replace(/\\\//g, '/');

    // Try extracting audio track names
    let audioNames = [];
    const audioMatch = html.match(/audio\s*:\s*\{[^}]*names\s*:\s*(\[[^\]]*\])/i);
    if (audioMatch) {
      try {
        audioNames = JSON.parse(audioMatch[1]);
      } catch (_) {}
    }

    // Check if it's a series with playlist/seasons
    let playlist = null;
    const plMatch = html.match(/playlist\s*:\s*(\{[\s\S]*?\})\s*,\s*default_season/i);
    if (plMatch) {
      try {
        playlist = JSON.parse(plMatch[1]);
      } catch (_) {}
    }

    return {
      provider: 'datavex',
      hlsUrl,
      referer: 'https://api.datavex.ws/',
      origin: 'https://api.datavex.ws',
      audioNames,
      playlist,
    };
  } catch (err) {
    console.warn('[scraper] datavex extract failed:', err.message);
    return null;
  }
}

/**
 * Try extracting direct HLS/MP4 URL from any embed URL if possible
 */
async function extractStreamFromEmbed(embedUrl) {
  if (!embedUrl) return null;
  if (embedUrl.includes('datavex.ws')) {
    return extractDatavexStream(embedUrl);
  }
  return null;
}

/**
 * Fetch detailed movie page + player tabs + direct HLS stream (when available)
 */
async function getMovieDetails(movieUrl) {
  const safeUrl = absolutize(movieUrl);
  if (!safeUrl.startsWith(BASE_URL)) {
    throw new Error('Invalid movie URL host');
  }

  const cacheKey = `detail:${safeUrl}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const html = await fetchHtml(safeUrl);
  const $ = cheerio.load(html);

  const title = $('h1').first().text().trim();
  const altTitle = $('.altName').first().text().trim();

  // Poster
  const rawPoster = $('.posterBlock img').first().attr('src') || $('.posterBlock img').first().attr('data-src') || '';
  const poster = absolutize(rawPoster);

  // Metadata table
  const info = {};
  $('.post__info tr').each((_, tr) => {
    const key = $(tr).find('td.l').text().replace(':', '').trim();
    const val = $(tr).find('td').last().text().replace(/\s+/g, ' ').trim();
    if (key && val) info[key] = val;
  });

  // Ratings
  const imdb = $('.b-post__info_rates.imdb .bold').first().text().trim();
  const kp = $('.b-post__info_rates.kp .bold').first().text().trim();

  // Description (try JSON-LD first, then DOM)
  let description = '';
  $('script[type="application/ld+json"]').each((_, el) => {
    if (description) return;
    try {
      const json = JSON.parse($(el).text());
      if (json.description) description = String(json.description).trim();
    } catch (_) {}
  });
  if (!description) {
    description = $('.postBody .postDescription, .full-text, .story, [itemprop="description"]')
      .first()
      .text()
      .trim();
  }

  // Player tabs (embed URLs)
  const players = [];
  const seenSrc = new Set();

  $('li[data-src]').each((_, el) => {
    const src = absolutize($(el).attr('data-src'));
    const name = $(el).text().trim() || `Плеер ${players.length + 1}`;
    if (src && !seenSrc.has(src)) {
      seenSrc.add(src);
      players.push({ name, url: src, type: 'iframe' });
    }
  });

  // Fallback: check iframe inside .js-player-container
  $('.js-player-container iframe').each((_, el) => {
    const src = absolutize($(el).attr('data-src') || $(el).attr('src'));
    if (src && !seenSrc.has(src)) {
      seenSrc.add(src);
      players.push({ name: `Плеер ${players.length + 1}`, url: src, type: 'iframe' });
    }
  });

  // Extract direct HLS stream from supported players (prioritize datavex for ad-free custom player!)
  let directStream = null;
  for (const p of players) {
    if (p.url.includes('datavex.ws')) {
      const stream = await extractStreamFromEmbed(p.url);
      if (stream && stream.hlsUrl) {
        directStream = stream;
        p.hasDirectStream = true;
        break;
      }
    }
  }

  // Related movies
  const related = [];
  $('.related .postItem, .b-content__inline_item, .related-item').each((_, el) => {
    const $el = $(el);
    const a = $el.find('a').first();
    const rUrl = absolutize(a.attr('href'));
    const img = $el.find('img').first();
    const rTitle = a.attr('title') || img.attr('alt') || $el.text().trim();
    const rPoster = absolutize(img.attr('data-src') || img.attr('src'));
    if (rUrl && rTitle && rPoster && !rPoster.startsWith('data:')) {
      related.push({ title: rTitle.trim(), url: rUrl, poster: rPoster });
    }
  });

  const data = {
    url: safeUrl,
    title,
    altTitle,
    poster,
    description,
    imdb: imdb && imdb !== 'Нет данных' ? imdb : null,
    kp: kp && kp !== 'Нет данных' ? kp : null,
    info,
    directStream,
    players,
    related: related.slice(0, 8),
  };

  // Cache for 10 min (HLS tokens usually last hours)
  setCache(cacheKey, data, 10 * 60 * 1000);
  return data;
}

module.exports = {
  BASE_URL,
  getMovies,
  searchMovies,
  getMovieDetails,
};
