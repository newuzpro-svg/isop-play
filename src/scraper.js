const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

const BASE_URL = (process.env.SOURCE_BASE || 'https://hdrezka.film').replace(/\/+$/, '');
const CATALOG_PATH = path.join(__dirname, '..', 'data', 'catalog.json');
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

// Lazy-loaded bundled catalog snapshot (used when live site blocks cloud server IPs)
let catalogCache = null;
let catalogMtime = 0;
function loadCatalog() {
  try {
    if (!fs.existsSync(CATALOG_PATH)) return null;
    const stat = fs.statSync(CATALOG_PATH);
    if (!catalogCache || stat.mtimeMs !== catalogMtime) {
      catalogCache = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
      catalogMtime = stat.mtimeMs;
    }
    return catalogCache;
  } catch (err) {
    console.warn('[scraper] catalog load failed:', err.message);
    return null;
  }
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

function extractIdFromUrl(url) {
  const m = String(url || '').match(/\/(\d+)-/);
  return m ? m[1] : '';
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
      lastErr = new Error(`HTTP ${res.status}`);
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

/**
 * Extract a balanced JSON array starting at the first '[' after `keyRegex`.
 */
function extractJsonArrayAfterKey(text, keyRegex) {
  const match = keyRegex.exec(text);
  if (!match) return null;
  const start = text.indexOf('[', match.index + match[0].length - 1);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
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
    const id = extractIdFromUrl(url);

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
    const url = normalizeSourceUrl(linkEl.attr('href') || $el.find('.postItem-cover').attr('data-link') || '');
    const title = linkEl.text().trim() || $el.find('img.poster').attr('alt')?.trim() || '';
    const imgEl = $el.find('img.poster').first();
    const rawPoster = imgEl.attr('data-src') || imgEl.attr('src') || '';
    const poster = rawPoster.startsWith('data:') ? '' : absolutize(rawPoster);
    const type = $el.find('.entity').first().text().trim() || 'Фильм';
    const misc = $el.find('.misc').first().text().trim() || '';
    const yearMatch = misc.match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? yearMatch[0] : '';

    if (url && title) {
      items.push({ id: id || extractIdFromUrl(url), title, url, poster, type, misc, year });
    }
  });

  const hasNext =
    $('.pagination a:contains("→"), .b-navigation a.next, a[rel="next"]').length > 0 ||
    $('.b-navigation__next').length > 0 ||
    $('.nav_ext').length > 0 ||
    items.length >= 16;

  return { items, hasNext };
}

function getCatalogMovies(category, page, pageSize = 15) {
  const catalog = loadCatalog();
  if (!catalog || !catalog.categories) return null;
  const list = catalog.categories[category] || catalog.categories.new || [];
  if (!list.length) return null;
  const start = (page - 1) * pageSize;
  const items = list.slice(start, start + pageSize);
  const hasNext = start + pageSize < list.length;
  return { category, page, items, hasNext, source: 'catalog' };
}

function searchCatalog(query, page, pageSize = 15) {
  const catalog = loadCatalog();
  if (!catalog) return null;
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { query: '', page: 1, items: [], hasNext: false };

  const seen = new Set();
  const pool = [];
  for (const list of Object.values(catalog.categories || {})) {
    for (const item of list || []) {
      const key = item.url || item.id;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      pool.push(item);
    }
  }
  const details = catalog.details || {};

  const matched = pool.filter((item) => {
    const d = details[item.url] || {};
    const hay = [item.title, item.misc, item.type, d.altTitle, d.description]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  const start = (page - 1) * pageSize;
  return {
    query: query.trim(),
    page,
    items: matched.slice(start, start + pageSize),
    hasNext: start + pageSize < matched.length,
    source: 'catalog',
  };
}

function findCatalogDetail(safeUrl) {
  const catalog = loadCatalog();
  if (!catalog || !catalog.details) return null;
  if (catalog.details[safeUrl]) return catalog.details[safeUrl];

  // Match by normalized pathname or numeric ID
  const targetId = extractIdFromUrl(safeUrl);
  let targetPath = '';
  try {
    targetPath = new URL(safeUrl).pathname;
  } catch {}

  for (const [k, v] of Object.entries(catalog.details)) {
    if (targetPath && k.endsWith(targetPath)) return v;
    if (targetId && extractIdFromUrl(k) === targetId) return v;
  }
  return null;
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
    // Fallback 1: bundled catalog snapshot (has posters + metadata + datavex player IDs!)
    const fromCatalog = getCatalogMovies(category, safePage);
    if (fromCatalog && fromCatalog.items.length > 0) {
      console.warn(`[scraper] Live list unavailable (${err.message}), using catalog snapshot for ${category} p${safePage}`);
      setCache(cacheKey, fromCatalog, 2 * 60 * 1000);
      return fromCatalog;
    }

    // Fallback 2: RSS feed for page 1
    if (safePage === 1) {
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
    }

    throw new Error('Ma’lumotlarni yuklab bo‘lmadi, birozdan so‘ng qayta urinib ko‘ring.');
  }
}

/**
 * Search movies
 */
async function searchMovies(query, page = 1) {
  const q = String(query || '').trim();
  if (!q) return { query: '', page: 1, items: [], hasNext: false };

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const cacheKey = `search:${q.toLowerCase()}:${safePage}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  try {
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
  } catch (err) {
    console.warn(`[scraper] Live search unavailable (${err.message}), searching catalog snapshot`);
    const fromCatalog = searchCatalog(q, safePage);
    if (fromCatalog) {
      setCache(cacheKey, fromCatalog, 60 * 1000);
      return fromCatalog;
    }
    throw new Error('Qidiruvda vaqtinchalik xatolik, birozdan so‘ng qayta urinib ko‘ring.');
  }
}

/**
 * Extract direct HLS stream (movie OR series seasons/episodes) from api.datavex.ws embed page
 */
async function extractDatavexStream(embedUrl) {
  try {
    const html = await fetchHtml(embedUrl, BASE_URL + '/');

    // Single movie HLS URL
    let hlsUrl = '';
    const hlsMatch = html.match(/source\s*:\s*\{[\s\S]*?hls\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i)
      || html.match(/hls\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
    if (hlsMatch) {
      hlsUrl = hlsMatch[1].replace(/\\\//g, '/');
    }

    // Audio track names (movie)
    let audioNames = [];
    const audioMatch = html.match(/audio\s*:\s*\{[^}]*names\s*:\s*(\[[^\]]*\])/i);
    if (audioMatch) {
      try {
        audioNames = JSON.parse(audioMatch[1]);
      } catch (_) {}
    }

    // Series seasons/episodes playlist
    let seasons = null;
    const rawSeasons = extractJsonArrayAfterKey(html, /seasons\s*:\s*\[/);
    if (Array.isArray(rawSeasons) && rawSeasons.length > 0) {
      seasons = rawSeasons
        .filter((s) => Array.isArray(s.episodes) && s.episodes.some((e) => e && e.hls))
        .map((s) => ({
          season: Number(s.season) || 1,
          episodes: s.episodes
            .filter((e) => e && e.hls)
            .map((e) => ({
              episode: String(e.episode),
              title: e.title || `Qism ${e.episode}`,
              hlsUrl: String(e.hls).replace(/\\\//g, '/'),
              duration: Number(e.duration) || 0,
            })),
        }))
        .filter((s) => s.episodes.length > 0);
      if (!seasons.length) seasons = null;
    }

    // For series, default hlsUrl to the first episode
    if (!hlsUrl && seasons && seasons[0]?.episodes[0]?.hlsUrl) {
      hlsUrl = seasons[0].episodes[0].hlsUrl;
    }

    if (!hlsUrl) return null;

    return {
      provider: 'datavex',
      hlsUrl,
      referer: 'https://api.datavex.ws/',
      origin: 'https://api.datavex.ws',
      audioNames,
      seasons,
    };
  } catch (err) {
    console.warn('[scraper] stream extract failed:', err.message);
    return null;
  }
}

async function resolveDirectStream(players) {
  if (!Array.isArray(players)) return null;
  for (const p of players) {
    if (p && p.url && p.url.includes('datavex.ws')) {
      const stream = await extractDatavexStream(p.url);
      if (stream && stream.hlsUrl) {
        p.hasDirectStream = true;
        return stream;
      }
    }
  }
  return null;
}

function parseDetailPage(html, safeUrl) {
  const $ = cheerio.load(html);

  const title = $('h1').first().text().trim();
  const altTitle = $('.altName').first().text().trim();

  const rawPoster = $('.posterBlock img').first().attr('src') || $('.posterBlock img').first().attr('data-src') || '';
  const poster = absolutize(rawPoster);

  const info = {};
  $('.post__info tr').each((_, tr) => {
    const key = $(tr).find('td.l').text().replace(':', '').trim();
    const val = $(tr).find('td').last().text().replace(/\s+/g, ' ').trim();
    if (key && val) info[key] = val;
  });

  const imdb = $('.b-post__info_rates.imdb .bold').first().text().trim();
  const kp = $('.b-post__info_rates.kp .bold').first().text().trim();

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

  $('.js-player-container iframe').each((_, el) => {
    const src = absolutize($(el).attr('data-src') || $(el).attr('src'));
    if (src && !seenSrc.has(src)) {
      seenSrc.add(src);
      players.push({ name: `Плеер ${players.length + 1}`, url: src, type: 'iframe' });
    }
  });

  const related = [];
  $('.related .postItem, .b-content__inline_item, .related-item').each((_, el) => {
    const $el = $(el);
    const a = $el.find('a').first();
    const rUrl = normalizeSourceUrl(a.attr('href'));
    const img = $el.find('img').first();
    const rTitle = a.attr('title') || img.attr('alt') || $el.text().trim();
    const rPoster = absolutize(img.attr('data-src') || img.attr('src'));
    if (rUrl && rTitle && rPoster && !rPoster.startsWith('data:')) {
      related.push({ title: rTitle.trim(), url: rUrl, poster: rPoster });
    }
  });

  return {
    url: safeUrl,
    title,
    altTitle,
    poster,
    description,
    imdb: imdb && imdb !== 'Нет данных' ? imdb : null,
    kp: kp && kp !== 'Нет данных' ? kp : null,
    info,
    players,
    related: related.slice(0, 8),
  };
}

/**
 * Fetch detailed movie page + player tabs + direct HLS stream (when available)
 */
async function getMovieDetails(movieUrl, { skipStream = false } = {}) {
  const safeUrl = normalizeSourceUrl(movieUrl);
  if (!safeUrl.startsWith(BASE_URL)) {
    throw new Error('Noto‘g‘ri havola');
  }

  const cacheKey = skipStream ? `meta:${safeUrl}` : `detail:${safeUrl}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  let baseData = null;
  try {
    const html = await fetchHtml(safeUrl);
    baseData = parseDetailPage(html, safeUrl);
  } catch (err) {
    console.warn(`[scraper] Live detail unavailable (${err.message}), checking catalog snapshot`);
    const cachedDetail = findCatalogDetail(safeUrl);
    if (cachedDetail) {
      baseData = {
        ...cachedDetail,
        players: (cachedDetail.players || []).map((p) => ({ ...p })),
      };
    } else {
      throw new Error('Kino ma’lumotlarini yuklab bo‘lmadi, birozdan so‘ng qayta urinib ko‘ring.');
    }
  }

  let directStream = null;
  if (!skipStream) {
    directStream = await resolveDirectStream(baseData.players);
  }

  // Never leak third-party ad-filled iframe URLs when an ad-free direct HLS stream exists
  const players = directStream
    ? (baseData.players || []).filter((p) => p && p.url && p.url.includes('datavex.ws'))
    : baseData.players || [];

  const data = {
    ...baseData,
    players,
    directStream,
  };

  setCache(cacheKey, data, skipStream ? 30 * 60 * 1000 : 10 * 60 * 1000);
  return data;
}

module.exports = {
  BASE_URL,
  getMovies,
  searchMovies,
  getMovieDetails,
  extractDatavexStream,
};
