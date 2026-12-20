const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');
const {
  GENRE_MAP,
  matchesYearFilter,
  fetchGlobalCatalogPage,
  searchGlobalMovies,
  getGlobalMovieDetails,
} = require('./globalCatalog');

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
  if (cache.size > 300) {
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
  if (String(url).startsWith('imdb:')) return String(url);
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

function dedupeKey(item) {
  const normTitle = String(item?.title || '')
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, '');
  const yr = String(item?.year || '').slice(0, 4);
  return `${normTitle}|${yr}`;
}

function dedupeItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || !item.url || !item.title) continue;
    const key = dedupeKey(item);
    if (seen.has(key) || seen.has(item.url)) continue;
    seen.add(key);
    seen.add(item.url);
    out.push(item);
  }
  return out;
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
    items.length >= 10;

  return { items, hasNext };
}

function parseRatingNum(val) {
  const m = String(val || '').match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

function filterAndSortLocal({ category = 'new', genre = '', year = '', sort = 'newest' } = {}) {
  const catalog = loadCatalog();
  if (!catalog || !catalog.categories) return [];

  const details = catalog.details || {};
  let pool = [];

  if (category === 'top') {
    const seen = new Set();
    for (const list of Object.values(catalog.categories)) {
      for (const item of list || []) {
        if (!item?.url || seen.has(item.url)) continue;
        seen.add(item.url);
        pool.push(item);
      }
    }
  } else {
    pool = (catalog.categories[category] || []).slice();
  }

  const gInfo = genre && GENRE_MAP[genre] ? GENRE_MAP[genre] : null;
  if (gInfo) {
    const ruKey = gInfo.ru.toLowerCase();
    const enKey = gInfo.en.toLowerCase();
    pool = pool.filter((item) => {
      const d = details[item.url] || {};
      const hay = [item.genres, item.misc, d.info?.['Жанр']].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(ruKey) || hay.includes(enKey);
    });
  }

  if (year) {
    pool = pool.filter((item) => {
      const d = details[item.url] || {};
      return matchesYearFilter(item.year || item.misc || d.info?.['Дата выхода'], year);
    });
  }

  if (sort === 'rating' || category === 'top') {
    pool.sort((a, b) => {
      const ra = parseRatingNum(a.rating || details[a.url]?.imdb || details[a.url]?.kp);
      const rb = parseRatingNum(b.rating || details[b.url]?.imdb || details[b.url]?.kp);
      return rb - ra;
    });
  } else if (sort === 'year') {
    pool.sort((a, b) => {
      const ya = parseInt(String(a.year || '0').slice(0, 4), 10) || 0;
      const yb = parseInt(String(b.year || '0').slice(0, 4), 10) || 0;
      return yb - ya;
    });
  }

  return pool;
}

function searchCatalogLocal(query) {
  const catalog = loadCatalog();
  if (!catalog) return [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];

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

  return pool.filter((item) => {
    const d = details[item.url] || {};
    const hay = [item.title, item.misc, item.genres, item.type, d.altTitle, d.description]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

function findCatalogDetail(safeUrl) {
  const catalog = loadCatalog();
  if (!catalog || !catalog.details) return null;
  if (catalog.details[safeUrl]) return catalog.details[safeUrl];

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
 * Fetch movies list from category with genre/year/sort filters & seamless unlimited pagination.
 * Pass `localOnly: true` (used by scripts/syncCatalog.js) to scrape only the source HTML pages.
 */
async function getMovies({
  category = 'new',
  page = 1,
  genre = '',
  year = '',
  sort = 'newest',
  localOnly = false,
} = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const pageSize = 16;

  if (localOnly) {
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
    const html = await fetchHtml(targetUrl);
    return {
      category,
      page: safePage,
      ...parseListPage(html),
    };
  }

  const cacheKey = `list:${category}:${safePage}:${genre}:${year}:${sort}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const localMatched = filterAndSortLocal({ category, genre, year, sort });
  const totalLocal = localMatched.length;
  const start = (safePage - 1) * pageSize;
  let items = localMatched.slice(start, start + pageSize);

  // If local snapshot fills the page, return immediately with hasNext: true (global catalog continues seamlessly!)
  if (items.length >= 12) {
    const result = {
      category,
      page: safePage,
      genre,
      year,
      sort,
      items,
      hasNext: true,
      source: 'catalog',
    };
    setCache(cacheKey, result, 5 * 60 * 1000);
    return result;
  }

  // Otherwise supplement / continue seamlessly from live global Cinemeta + datavex catalog
  const globalSkip = Math.max(0, start - totalLocal);
  const globalRes = await fetchGlobalCatalogPage({
    category,
    genre,
    year,
    sort,
    skip: globalSkip,
    limit: pageSize,
  });

  items = dedupeItems(items.concat(globalRes.items || [])).slice(0, pageSize);

  const result = {
    category,
    page: safePage,
    genre,
    year,
    sort,
    items,
    hasNext: Boolean(globalRes.hasNext && items.length > 0),
    source: items.some((i) => String(i.url).startsWith('imdb:')) ? 'hybrid' : 'catalog',
  };
  setCache(cacheKey, result, 5 * 60 * 1000);
  return result;
}

/**
 * Search movies across BOTH local snapshot AND global IMDb/Cinemeta (Russian & English!)
 */
async function searchMovies(query, page = 1) {
  const q = String(query || '').trim();
  if (!q) return { query: '', page: 1, items: [], hasNext: false };

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const pageSize = 16;
  const cacheKey = `search:${q.toLowerCase()}:${safePage}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const localAll = searchCatalogLocal(q);
  const start = (safePage - 1) * pageSize;
  const localSlice = localAll.slice(start, start + pageSize);

  let globalRes = { items: [], hasNext: false };
  if (localSlice.length < pageSize) {
    globalRes = await searchGlobalMovies(q, safePage, pageSize);
  }

  const combined = dedupeItems(localSlice.concat(globalRes.items || [])).slice(0, pageSize);
  const hasNext = Boolean(
    localAll.length > start + pageSize || globalRes.hasNext || combined.length >= pageSize
  );

  const result = {
    query: q,
    page: safePage,
    items: combined,
    hasNext,
    source: 'hybrid',
  };
  setCache(cacheKey, result, 3 * 60 * 1000);
  return result;
}

/**
 * Extract direct HLS stream (movie OR series seasons/episodes) from api.datavex.ws embed page
 */
async function extractDatavexStream(embedUrl) {
  try {
    const html = await fetchHtml(embedUrl, BASE_URL + '/');

    let hlsUrl = '';
    const hlsMatch =
      html.match(/source\s*:\s*\{[\s\S]*?hls\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i) ||
      html.match(/hls\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
    if (hlsMatch) {
      hlsUrl = hlsMatch[1].replace(/\\\//g, '/');
    }

    let audioNames = [];
    const audioMatch = html.match(/audio\s*:\s*\{[^}]*names\s*:\s*(\[[^\]]*\])/i);
    if (audioMatch) {
      try {
        audioNames = JSON.parse(audioMatch[1]);
      } catch (_) {}
    }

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

const COLLAPS_RE = /(kinogram\.best|datavex\.ws|namy\.ws|embess\.ws|delivembd\.ws)/i;

async function resolveDirectStream(players) {
  if (!Array.isArray(players)) return null;
  for (const p of players) {
    if (p && p.url && COLLAPS_RE.test(p.url)) {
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
 * Fetch detailed movie page + player tabs + direct HLS stream (supports both catalog & imdb: specs)
 */
async function getMovieDetails(movieUrl, { skipStream = false, resolveServerStream = false } = {}) {
  const rawUrl = String(movieUrl || '').trim();
  if (rawUrl.startsWith('imdb:')) {
    const cacheKey = `detail:${rawUrl}`;
    const cached = getCache(cacheKey);
    if (cached) return cached;

    const baseData = await getGlobalMovieDetails(rawUrl);
    // Phone client extracts the direct HLS stream right from mirror cluster without server rate-limits/geo-block
    const data = { ...baseData, directStream: null };
    setCache(cacheKey, data, 30 * 60 * 1000);
    return data;
  }

  const safeUrl = normalizeSourceUrl(rawUrl);
  if (!safeUrl.startsWith(BASE_URL)) {
    throw new Error('Noto‘g‘ri havola');
  }

  const cacheKey = skipStream ? `meta:${safeUrl}` : `detail:${safeUrl}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  let baseData = null;
  if (!skipStream) {
    const cachedDetail = findCatalogDetail(safeUrl);
    if (cachedDetail) {
      baseData = {
        ...cachedDetail,
        players: (cachedDetail.players || []).map((p) => ({ ...p })),
      };
    }
  }

  if (!baseData) {
    try {
      const html = await fetchHtml(safeUrl);
      baseData = parseDetailPage(html, safeUrl);
    } catch (err) {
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
  }

  // Skip redundant server-side Collaps fetches by default so /api/movie responds in <5ms
  // and never triggers HTTP 422 rate-limits; the phone client extracts HLS with mirror failover.
  let directStream = null;
  if (resolveServerStream && !skipStream) {
    directStream = await resolveDirectStream(baseData.players);
  }

  const collapsPlayers = (baseData.players || []).filter((p) => p && p.url && COLLAPS_RE.test(p.url));
  const players = collapsPlayers.length > 0 ? collapsPlayers : baseData.players || [];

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
