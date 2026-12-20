const GENRE_MAP = {
  boevik: { ru: 'боевик', uz: 'Jangari', en: 'Action' },
  komedija: { ru: 'комедия', uz: 'Komediya', en: 'Comedy' },
  drama: { ru: 'драма', uz: 'Drama', en: 'Drama' },
  triller: { ru: 'триллер', uz: 'Triller', en: 'Thriller' },
  fantastika: { ru: 'фантастика', uz: 'Fantastika', en: 'Sci-Fi' },
  uzhasy: { ru: 'ужасы', uz: 'Qo‘rqinchli', en: 'Horror' },
  prikljuchenija: { ru: 'приключения', uz: 'Sarguzasht', en: 'Adventure' },
  melodrama: { ru: 'мелодрама', uz: 'Melodrama', en: 'Romance' },
  detektiv: { ru: 'детектив', uz: 'Detektiv', en: 'Mystery' },
  kriminal: { ru: 'криминал', uz: 'Kriminal', en: 'Crime' },
  fjentezi: { ru: 'фэнтези', uz: 'Fentezi', en: 'Fantasy' },
  semejnyj: { ru: 'семейный', uz: 'Oilaviy', en: 'Family' },
  istorija: { ru: 'история', uz: 'Tarixiy', en: 'History' },
  biografija: { ru: 'биография', uz: 'Biografiya', en: 'Biography' },
  voennyj: { ru: 'военный', uz: 'Harbiy', en: 'War' },
  sport: { ru: 'спорт', uz: 'Sport', en: 'Sport' },
};

const CINEMETA_BASE = 'https://v3-cinemeta.strem.io';
const IMDB_SUGGEST_BASE = 'https://v3.sg.media-imdb.com/suggestion/x';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function matchesYearFilter(yearStr, filter) {
  if (!filter) return true;
  const m = String(yearStr || '').match(/\b(19|20)\d{2}\b/);
  if (!m) return false;
  const y = Number(m[0]);
  if (/^\d{4}$/.test(filter)) return y === Number(filter);
  if (filter === 'older') return y < 2000;
  const range = filter.match(/^(\d{4})-(\d{4})$/);
  if (range) return y >= Number(range[1]) && y <= Number(range[2]);
  return true;
}

function buildMetaItem(m, cmType, category) {
  const year = String(m.releaseInfo || m.year || '').slice(0, 4);
  const typeLabel =
    cmType === 'series'
      ? 'Сериал'
      : category === 'multfilmy'
        ? 'Мультфильм'
        : category === 'anime'
          ? 'Аниме'
          : 'Фильм';

  return {
    id: m.id,
    imdbId: m.id,
    title: m.name || m.title || '',
    url: `imdb:${cmType}:${m.id}`,
    poster: m.poster || '',
    type: typeLabel,
    misc: [year, ...(m.genres || []).slice(0, 2)].filter(Boolean).join(', '),
    year,
    rating: m.imdbRating ? String(m.imdbRating) : '',
  };
}

/**
 * Fetch global catalog page directly from Cinemeta WITHOUT hammering the video provider
 * from the server IP (each phone extracts its own direct HLS URL once on tap).
 */
async function fetchGlobalCatalogPage({
  category = 'new',
  genre = '',
  year = '',
  sort = 'newest',
  skip = 0,
  limit = 16,
} = {}) {
  const cmType = category === 'serialy' ? 'series' : 'movie';
  let feed = 'top';
  const extras = [];

  const mappedGenre = genre && GENRE_MAP[genre] ? GENRE_MAP[genre].en : '';

  if (sort === 'rating' || category === 'top') {
    feed = 'imdbRating';
    if (mappedGenre) extras.push(`genre=${encodeURIComponent(mappedGenre)}`);
    else if (category === 'multfilmy' || category === 'anime') extras.push('genre=Animation');
  } else if (year && /^\d{4}$/.test(year) && !mappedGenre && category !== 'multfilmy' && category !== 'anime') {
    feed = 'year';
    extras.push(`genre=${encodeURIComponent(year)}`);
  } else {
    feed = 'top';
    if (mappedGenre) extras.push(`genre=${encodeURIComponent(mappedGenre)}`);
    else if (category === 'multfilmy' || category === 'anime') extras.push('genre=Animation');
  }

  const alignedSkip = Math.max(0, Math.floor(skip / 50) * 50);
  const subOffset = Math.max(0, skip - alignedSkip);
  if (alignedSkip > 0) extras.push(`skip=${alignedSkip}`);

  const extraPart = extras.length ? `/${extras.join('&')}` : '';
  const url = `${CINEMETA_BASE}/catalog/${cmType}/${feed}${extraPart}.json`;

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { items: [], hasNext: false };
    const json = await res.json();
    let metas = Array.isArray(json.metas) ? json.metas : [];

    if (year && feed !== 'year') {
      metas = metas.filter((m) => matchesYearFilter(m.releaseInfo || m.year, year));
    }

    if (sort === 'year') {
      metas = metas.slice().sort((a, b) => {
        const ya = parseInt(String(a.releaseInfo || a.year || '0').slice(0, 4), 10) || 0;
        const yb = parseInt(String(b.releaseInfo || b.year || '0').slice(0, 4), 10) || 0;
        return yb - ya;
      });
    } else if (sort === 'rating') {
      metas = metas.slice().sort((a, b) => (parseFloat(b.imdbRating) || 0) - (parseFloat(a.imdbRating) || 0));
    }

    const slice = metas.slice(subOffset, subOffset + limit);
    const items = slice
      .filter((m) => m && m.id && /^tt\d+$/i.test(m.id))
      .map((m) => buildMetaItem(m, cmType, category));

    const hasNext = metas.length > subOffset + limit || metas.length >= 45;
    return { items, hasNext, source: 'global' };
  } catch (err) {
    console.warn('[globalCatalog] fetchGlobalCatalogPage error:', err.message);
    return { items: [], hasNext: false };
  }
}

async function searchGlobalMovies(query, page = 1, limit = 16) {
  const q = String(query || '').trim();
  if (!q) return { items: [], hasNext: false };

  const encQ = encodeURIComponent(q);
  const [imdbRes, cmMovieRes, cmSeriesRes] = await Promise.allSettled([
    fetch(`${IMDB_SUGGEST_BASE}/${encQ}.json?includeVideos=0`, {
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(8000),
    }).then((r) => (r.ok ? r.json() : null)),
    fetch(`${CINEMETA_BASE}/catalog/movie/top/search=${encQ}.json`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(8000),
    }).then((r) => (r.ok ? r.json() : null)),
    fetch(`${CINEMETA_BASE}/catalog/series/top/search=${encQ}.json`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(8000),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  const seen = new Set();
  const candidates = [];

  const pushCandidate = (id, cmType, name, year, poster, genres, imdbRating) => {
    if (!id || !/^tt\d+$/i.test(id) || seen.has(id)) return;
    seen.add(id);
    candidates.push({
      id,
      cmType: cmType === 'series' ? 'series' : 'movie',
      name: name || '',
      releaseInfo: year ? String(year) : '',
      poster: poster || '',
      genres: Array.isArray(genres) ? genres : [],
      imdbRating: imdbRating || '',
    });
  };

  if (imdbRes.status === 'fulfilled' && imdbRes.value?.d) {
    for (const d of imdbRes.value.d) {
      if (!d || !d.id || !/^tt\d+$/i.test(d.id)) continue;
      // Filter out non-title entries (e.g. actors/video games without q)
      const qType = String(d.q || d.qid || '').toLowerCase();
      if (/video game|podcast/i.test(qType)) continue;
      const isSeries = /series|tv/i.test(qType);
      pushCandidate(
        d.id,
        isSeries ? 'series' : 'movie',
        d.l,
        d.y,
        d.i?.imageUrl || '',
        [],
        ''
      );
    }
  }

  if (cmMovieRes.status === 'fulfilled' && Array.isArray(cmMovieRes.value?.metas)) {
    for (const m of cmMovieRes.value.metas) {
      pushCandidate(m.id, 'movie', m.name, m.releaseInfo, m.poster, m.genres, m.imdbRating);
    }
  }

  if (cmSeriesRes.status === 'fulfilled' && Array.isArray(cmSeriesRes.value?.metas)) {
    for (const m of cmSeriesRes.value.metas) {
      pushCandidate(m.id, 'series', m.name, m.releaseInfo, m.poster, m.genres, m.imdbRating);
    }
  }

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const start = (safePage - 1) * limit;
  const items = candidates
    .slice(start, start + limit)
    .map((c) => buildMetaItem(c, c.cmType, c.cmType === 'series' ? 'serialy' : 'filmy'));

  return {
    items,
    hasNext: candidates.length > start + limit,
    source: 'global',
  };
}

async function getGlobalMovieDetails(imdbSpec) {
  const m = String(imdbSpec || '').match(/^imdb:(movie|series):(tt\d+)$/i);
  if (!m) throw new Error('Noto‘g‘ri havola');
  const cmType = m[1].toLowerCase();
  const imdbId = m[2];

  const metaRes = await fetch(`${CINEMETA_BASE}/meta/${cmType}/${imdbId}.json`, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(9000),
  })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  const meta = metaRes?.meta || {};
  const info = {};
  if (meta.releaseInfo) info['Дата выхода'] = String(meta.releaseInfo);
  if (Array.isArray(meta.genres) && meta.genres.length) info['Жанр'] = meta.genres.join(', ');
  if (meta.country) info['Страна'] = String(meta.country);
  if (Array.isArray(meta.director) && meta.director.length) info['Режиссер'] = meta.director.join(', ');
  if (Array.isArray(meta.cast) && meta.cast.length) info['В ролях'] = meta.cast.slice(0, 6).join(', ');

  return {
    url: `imdb:${cmType}:${imdbId}`,
    title: meta.name || imdbId,
    altTitle: meta.name || '',
    poster: meta.poster || '',
    description: meta.description || '',
    imdb: meta.imdbRating ? String(meta.imdbRating) : null,
    kp: null,
    info,
    players: [
      {
        name: 'HD Player',
        url: `https://api.kinogram.best/embed/imdb/${imdbId}`,
        type: 'hls',
      },
    ],
    directStream: null,
    related: [],
  };
}

module.exports = {
  GENRE_MAP,
  matchesYearFilter,
  fetchGlobalCatalogPage,
  searchGlobalMovies,
  getGlobalMovieDetails,
};
