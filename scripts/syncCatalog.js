const fs = require('fs');
const path = require('path');
const { getMovies, getMovieDetails } = require('../src/scraper');

const CATEGORY_PAGES = {
  new: 10,
  filmy: 14,
  serialy: 12,
  multfilmy: 12,
  anime: 10,
};
const CONCURRENCY = 8;
const OUT_PATH = path.join(__dirname, '..', 'data', 'catalog.json');

async function runPool(items, worker, limit = CONCURRENCY) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

function parseRating(detail) {
  const raw = String(detail.imdb || detail.kp || '').trim();
  const m = raw.match(/(\d+(?:\.\d+)?)/);
  return m ? m[1] : '';
}

async function main() {
  const rawCategories = {};
  const uniqueUrls = new Map();

  for (const [cat, pages] of Object.entries(CATEGORY_PAGES)) {
    const collected = [];
    const seen = new Set();
    for (let page = 1; page <= pages; page++) {
      try {
        const res = await getMovies({ category: cat, page, localOnly: true });
        if (!res.items || res.items.length === 0) break;
        let added = 0;
        for (const item of res.items) {
          if (!item.url || seen.has(item.url)) continue;
          seen.add(item.url);
          collected.push(item);
          if (!uniqueUrls.has(item.url)) uniqueUrls.set(item.url, item);
          added++;
        }
        console.log(`[sync] ${cat} page ${page}: +${added} (total ${collected.length})`);
        if (added === 0) break;
      } catch (err) {
        console.warn(`[sync] ${cat} page ${page} failed:`, err.message);
      }
    }
    rawCategories[cat] = collected;
  }

  const urls = Array.from(uniqueUrls.keys());
  console.log(`[sync] Fetching details for ${urls.length} unique titles (concurrency=${CONCURRENCY})...`);

  const details = {};
  let skippedNoHls = 0;
  let failCount = 0;

  await runPool(urls, async (url) => {
    try {
      const d = await getMovieDetails(url, { skipStream: true });
      const datavexPlayers = (d.players || []).filter(
        (p) => p && p.url && p.url.includes('datavex.ws')
      );
      if (datavexPlayers.length === 0) {
        skippedNoHls++;
        return;
      }
      details[url] = {
        url: d.url,
        title: d.title,
        altTitle: d.altTitle,
        poster: d.poster,
        description: String(d.description || '').slice(0, 450),
        imdb: d.imdb,
        kp: d.kp,
        info: d.info,
        players: datavexPlayers,
        related: (d.related || []).slice(0, 4),
      };
    } catch (err) {
      failCount++;
      if (failCount <= 10) console.warn(`[sync] detail failed (${url}):`, err.message);
    }
  });

  // Filter & enrich every category list with rating + lowercased genres
  const categories = {};
  for (const [cat, list] of Object.entries(rawCategories)) {
    categories[cat] = list
      .filter((item) => Boolean(details[item.url]))
      .map((item) => {
        const d = details[item.url];
        const rating = parseRating(d);
        const genres = [item.misc, d.info?.['Жанр']]
          .filter(Boolean)
          .join(', ')
          .toLowerCase();
        return {
          ...item,
          poster: item.poster || d.poster || '',
          rating,
          genres,
        };
      });
    console.log(`[sync] Ad-free ${cat}: ${categories[cat].length}/${list.length}`);
  }

  for (const d of Object.values(details)) {
    d.related = (d.related || []).filter((r) => Boolean(details[r.url])).slice(0, 4);
  }

  const snapshot = {
    updatedAt: new Date().toISOString(),
    categories,
    details,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(snapshot), 'utf8');
  const sizeKb = Math.round(fs.statSync(OUT_PATH).size / 1024);
  console.log(
    `[sync] Done! Saved ${OUT_PATH} (${sizeKb} KB). Ad-free titles: ${Object.keys(details).length}, skipped (no direct HLS): ${skippedNoHls}, failed: ${failCount}.`
  );
}

main().catch((err) => {
  console.error('[sync] Fatal:', err);
  process.exit(1);
});
