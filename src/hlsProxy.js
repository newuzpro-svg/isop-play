const { Readable } = require('stream');

const UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

function buildProxyUrl(targetUrl, referer, origin) {
  const params = new URLSearchParams({ url: targetUrl });
  if (referer) params.set('ref', referer);
  if (origin) params.set('org', origin);
  return `/api/hls-proxy?${params.toString()}`;
}

function resolveUrl(entry, baseUrl) {
  try {
    return new URL(entry, baseUrl).href;
  } catch {
    return entry;
  }
}

function rewriteM3u8(content, baseUrl, referer, origin) {
  const out = [];
  let inAdCue = false;

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();

    // Detect SCTE-35 / SSAI ad-break markers
    if (trimmed.startsWith('#EXT-X-CUE-OUT')) {
      inAdCue = true;
      continue;
    }
    if (trimmed.startsWith('#EXT-X-CUE-IN')) {
      inAdCue = false;
      continue;
    }
    if (
      trimmed.startsWith('#EXT-X-DATERANGE') &&
      (/SCTE35-OUT/i.test(trimmed) || /CLASS="com\.apple\.hls\.interstitial"/i.test(trimmed))
    ) {
      inAdCue = true;
      continue;
    }
    if (trimmed.startsWith('#EXT-X-DATERANGE') && /SCTE35-IN/i.test(trimmed)) {
      inAdCue = false;
      continue;
    }
    if (trimmed.startsWith('#EXT-X-DATERANGE') && /CLASS="com\.apple\.hls\.interstitial"/i.test(trimmed)) {
      continue;
    }

    if (inAdCue) continue;

    if (!trimmed) {
      out.push(line);
      continue;
    }

    // Rewrite URI="..." inside #EXT-X-MEDIA, #EXT-X-KEY, #EXT-X-MAP, etc.
    if (trimmed.startsWith('#')) {
      out.push(
        line.replace(/URI="([^"]+)"/g, (_, uri) => {
          const abs = resolveUrl(uri, baseUrl);
          return `URI="${buildProxyUrl(abs, referer, origin)}"`;
        })
      );
      continue;
    }

    // Media / variant playlist URL line
    const abs = resolveUrl(trimmed, baseUrl);
    out.push(buildProxyUrl(abs, referer, origin));
  }

  return out.join('\n');
}

function isAllowedProtocol(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function handleHlsProxy(req, res) {
  const targetUrl = req.query.url;
  const referer = req.query.ref || 'https://api.datavex.ws/';
  const origin = req.query.org || 'https://api.datavex.ws';

  if (!targetUrl || !isAllowedProtocol(targetUrl)) {
    return res.status(400).send('Invalid url');
  }

  const headers = {
    'User-Agent': UA,
    'Referer': referer,
    'Origin': origin,
    'Accept': '*/*',
  };

  if (req.headers.range) {
    headers['Range'] = req.headers.range;
  }

  try {
    const upstream = await fetch(targetUrl, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).send(`Upstream error: ${upstream.status}`);
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const isPlaylist =
      targetUrl.includes('.m3u8') ||
      contentType.includes('mpegurl') ||
      contentType.includes('x-mpegurl');

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');

    if (isPlaylist) {
      const text = await upstream.text();
      const rewritten = rewriteM3u8(text, upstream.url || targetUrl, referer, origin);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(rewritten);
    }

    // Stream binary video/audio segments directly
    res.status(upstream.status);
    if (contentType) res.setHeader('Content-Type', contentType);
    for (const h of ['content-length', 'content-range', 'accept-ranges', 'cache-control']) {
      const val = upstream.headers.get(h);
      if (val) res.setHeader(h, val);
    }

    if (req.method === 'HEAD' || !upstream.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    req.on('close', () => nodeStream.destroy());
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).send(`Proxy error: ${err.message}`);
    }
  }
}

async function handleImageProxy(req, res) {
  const targetUrl = req.query.url;
  if (!targetUrl || !isAllowedProtocol(targetUrl)) {
    return res.status(400).send('Invalid url');
  }

  try {
    const upstream = await fetch(targetUrl, {
      headers: {
        'User-Agent': UA,
        'Referer': 'https://hdrezka.film/',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) return res.status(upstream.status).end();

    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');

    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buf);
  } catch {
    return res.status(502).end();
  }
}

module.exports = {
  buildProxyUrl,
  rewriteM3u8,
  handleHlsProxy,
  handleImageProxy,
};
