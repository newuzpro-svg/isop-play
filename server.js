require('dotenv').config();

const path = require('path');
const express = require('express');
const cors = require('cors');
const { getMovies, searchMovies, getMovieDetails } = require('./src/scraper');
const { buildProxyUrl, handleHlsProxy, handleImageProxy } = require('./src/hlsProxy');
const { startBot } = require('./src/bot');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const WEBAPP_URL = (process.env.WEBAPP_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');

const app = express();
app.use(cors());
app.use(express.json());

// Static Telegram Mini App frontend (no-store prevents stale WebView cache on mobile)
app.use(
  express.static(path.join(__dirname, 'public'), {
    maxAge: 0,
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      }
    },
  })
);

app.get('/api/health', (_, res) => {
  res.json({
    ok: true,
    webappConfigured: Boolean(WEBAPP_URL && /^https:\/\//i.test(WEBAPP_URL) && !WEBAPP_URL.includes('YOUR_HTTPS_URL')),
    botConfigured: Boolean(BOT_TOKEN && !BOT_TOKEN.includes('YOUR_TELEGRAM_BOT_TOKEN')),
  });
});

app.get('/api/movies', async (req, res) => {
  try {
    const category = String(req.query.category || 'new');
    const page = parseInt(req.query.page, 10) || 1;
    const genre = String(req.query.genre || '').trim();
    const year = String(req.query.year || '').trim();
    const sort = String(req.query.sort || 'newest').trim();
    const data = await getMovies({ category, page, genre, year, sort });
    res.json(data);
  } catch (err) {
    console.error('[/api/movies]', err.message);
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const page = parseInt(req.query.page, 10) || 1;
    const data = await searchMovies(q, page);
    res.json(data);
  } catch (err) {
    console.error('[/api/search]', err.message);
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/movie', async (req, res) => {
  try {
    const url = String(req.query.url || '').trim();
    if (!url) return res.status(400).json({ error: 'url is required' });

    const data = await getMovieDetails(url);
    const response = { ...data };

    if (data.directStream && data.directStream.hlsUrl) {
      const ref = data.directStream.referer;
      const org = data.directStream.origin;
      const proxiedSeasons = Array.isArray(data.directStream.seasons)
        ? data.directStream.seasons.map((s) => ({
            ...s,
            episodes: (s.episodes || []).map((ep) => ({
              ...ep,
              proxiedUrl: buildProxyUrl(ep.hlsUrl, ref, org),
            })),
          }))
        : null;

      response.directStream = {
        ...data.directStream,
        proxiedUrl: buildProxyUrl(data.directStream.hlsUrl, ref, org),
        seasons: proxiedSeasons,
      };
    }

    res.json(response);
  } catch (err) {
    console.error('[/api/movie]', err.message);
    res.status(502).json({ error: err.message });
  }
});

app.options('/api/hls-proxy', (_, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.status(204).end();
});
app.get('/api/hls-proxy', handleHlsProxy);
app.head('/api/hls-proxy', handleHlsProxy);

app.get('/api/img-proxy', handleImageProxy);

// Fallback to Mini App SPA
app.get('*', (_, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] Running on http://localhost:${PORT}`);
  startBot({ token: BOT_TOKEN, webappUrl: WEBAPP_URL });
});
