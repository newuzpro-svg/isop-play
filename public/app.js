(function () {
  const tg = window.Telegram?.WebApp;
  if (tg) {
    tg.ready();
    tg.expand();
    try {
      tg.setHeaderColor('#090a0f');
      tg.setBackgroundColor('#090a0f');
    } catch {}
  }

  const FAVS_KEY = 'isop_favorites_v1';
  const CATEGORY_TITLES = {
    new: '🆕 Yangi kinolar',
    filmy: '🔥 Filmlar',
    serialy: '📺 Seriallar',
    multfilmy: '🎨 Multfilmlar',
    anime: '⛩ Anime',
    top: '⭐ Top kinolar',
    search: '🔍 Qidiruv',
    favs: '❤️ Saqlanganlar',
  };

  let currentTab = 'new';
  let currentCategory = 'new';
  let currentPage = 1;
  let currentQuery = '';
  let currentGenre = '';
  let currentYear = '';
  let currentSort = 'newest';
  let hasNext = false;
  let isLoading = false;
  let loadedItems = [];
  let activeMovieDetail = null;
  let activeSourceIdx = 0;

  // DOM refs
  const movieGrid = document.getElementById('movie-grid');
  const sectionTitle = document.getElementById('section-title');
  const sectionCount = document.getElementById('section-count');
  const loader = document.getElementById('catalog-loader');
  const emptyState = document.getElementById('catalog-empty');
  const emptyText = document.getElementById('empty-text');
  const paginationBar = document.getElementById('pagination-bar');
  const pagePrev = document.getElementById('page-prev');
  const pageNext = document.getElementById('page-next');
  const pageNumbers = document.getElementById('page-numbers');
  const categoryStrip = document.getElementById('category-strip');
  const filterBar = document.getElementById('filter-bar');
  const filterGenre = document.getElementById('filter-genre');
  const filterYear = document.getElementById('filter-year');
  const filterSort = document.getElementById('filter-sort');
  const filterReset = document.getElementById('filter-reset');
  const btnRefresh = document.getElementById('btn-refresh');
  const searchInput = document.getElementById('search-input');
  const searchClear = document.getElementById('search-clear');
  const continueSection = document.getElementById('continue-section');
  const continueList = document.getElementById('continue-list');
  const btnClearHistory = document.getElementById('btn-clear-history');

  const modal = document.getElementById('player-modal');
  const modalBack = document.getElementById('modal-back');
  const modalTitle = document.getElementById('modal-title');
  const modalSubtitle = document.getElementById('modal-subtitle');
  const btnFav = document.getElementById('btn-fav');
  const sourceSwitcher = document.getElementById('source-switcher');
  const episodesBar = document.getElementById('episodes-bar');
  const movieDetails = document.getElementById('movie-details');
  const relatedSection = document.getElementById('related-section');
  const relatedList = document.getElementById('related-list');

  function proxyImg(url) {
    if (!url) return '';
    return `/api/img-proxy?url=${encodeURIComponent(url)}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function posterImgAttrs(url, alt) {
    const safeUrl = escapeHtml(url || '');
    const safeProxy = escapeHtml(proxyImg(url));
    const safeAlt = escapeHtml(alt || '');
    return `src="${safeUrl}" referrerpolicy="no-referrer" loading="lazy" alt="${safeAlt}" data-proxy="${safeProxy}" onerror="if(!this.dataset.retried&&this.dataset.proxy){this.dataset.retried='1';this.src=this.dataset.proxy;}else{this.style.opacity='0.2';}"`;
  }

  function loadFavs() {
    try {
      return JSON.parse(localStorage.getItem(FAVS_KEY) || '[]');
    } catch {
      return [];
    }
  }

  function saveFavs(list) {
    localStorage.setItem(FAVS_KEY, JSON.stringify(list));
  }

  function isFav(url) {
    return loadFavs().some((x) => x.url === url);
  }

  function toggleFav(movie) {
    const list = loadFavs();
    const idx = list.findIndex((x) => x.url === movie.url);
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.unshift({
        url: movie.url,
        title: movie.title,
        poster: movie.poster,
        type: movie.type || 'Фильм',
        misc: movie.misc || '',
        rating: movie.rating || '',
      });
    }
    saveFavs(list);
    updateFavButton();
    if (tg?.HapticFeedback) {
      try {
        tg.HapticFeedback.impactOccurred('light');
      } catch {}
    }
    if (currentTab === 'favs') renderFavs();
  }

  function updateFavButton() {
    if (!activeMovieDetail) return;
    const saved = isFav(activeMovieDetail.url);
    btnFav.classList.toggle('active', saved);
    const path = btnFav.querySelector('path');
    if (path) path.setAttribute('fill', saved ? 'currentColor' : 'none');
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

  const STREAM_MIRRORS = [
    'https://api.kinogram.best',
    'https://api.datavex.ws',
    'https://api.namy.ws',
    'https://api.embess.ws',
  ];
  const COLLAPS_RE = /(kinogram\.best|datavex\.ws|namy\.ws|embess\.ws|delivembd\.ws)/i;
  const STREAM_CACHE_TTL = 10 * 60 * 1000;

  function isCollapsUrl(u) {
    return typeof u === 'string' && COLLAPS_RE.test(u);
  }

  function parseCollapsHtml(html) {
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    const rawTitle = titleMatch ? titleMatch[1].trim() : '';
    const ruTitle = rawTitle && !/^player$/i.test(rawTitle) ? rawTitle : '';

    let hlsUrl = '';
    const hlsMatch =
      html.match(/source\s*:\s*\{[\s\S]*?hls\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i) ||
      html.match(/hls\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
    if (hlsMatch) {
      hlsUrl = hlsMatch[1].replace(/\\\//g, '/');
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
            .map((e) => {
              const epUrl = String(e.hls).replace(/\\\//g, '/');
              return {
                episode: String(e.episode),
                title: e.title || `Qism ${e.episode}`,
                hlsUrl: epUrl,
                playUrl: epUrl,
                duration: Number(e.duration) || 0,
              };
            }),
        }))
        .filter((s) => s.episodes.length > 0);
      if (!seasons.length) seasons = null;
    }

    if (!hlsUrl && seasons && seasons[0]?.episodes[0]?.hlsUrl) {
      hlsUrl = seasons[0].episodes[0].hlsUrl;
    }

    if (!hlsUrl) return null;
    return { hlsUrl, playUrl: hlsUrl, seasons, ruTitle };
  }

  async function extractDirectStreamClient(embedUrl) {
    let embedPath = '';
    try {
      const parsed = new URL(embedUrl);
      embedPath = parsed.pathname + parsed.search;
    } catch {
      return null;
    }

    const cacheKey = `isop_stream_${embedPath}`;
    try {
      const raw = sessionStorage.getItem(cacheKey);
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && cached.hlsUrl && Date.now() - (cached.ts || 0) < STREAM_CACHE_TTL) {
          return cached;
        }
      }
    } catch {}

    for (const mirror of STREAM_MIRRORS) {
      try {
        const res = await fetch(`${mirror}${embedPath}`, { credentials: 'omit' });
        if (res.status === 404) {
          // Title genuinely not present in video database
          return null;
        }
        if (!res.ok) {
          // Temporary rate limit (422/429) or mirror issue -> try next mirror
          continue;
        }
        const html = await res.text();
        const stream = parseCollapsHtml(html);
        if (stream && stream.hlsUrl) {
          try {
            sessionStorage.setItem(cacheKey, JSON.stringify({ ...stream, ts: Date.now() }));
          } catch {}
          return stream;
        }
      } catch {
        // Network/CORS error on this mirror -> try next mirror
      }
    }
    return null;
  }

  // Retry callback when HLS player errors (never use ad-filled third-party iframes)
  const player = new window.CinemaPlayer(() => {
    if (!activeMovieDetail?.activeStream?.playUrl) return;
    player.playHls(activeMovieDetail.activeStream.playUrl, {
      url: activeMovieDetail.url,
      title: activeMovieDetail.title,
      poster: activeMovieDetail.poster,
    });
  });

  function updateFilterResetVisibility() {
    const dirty = Boolean(currentGenre || currentYear || currentSort !== 'newest');
    filterReset.classList.toggle('hidden', !dirty);
  }

  function syncCategoryAndNavUI() {
    categoryStrip.querySelectorAll('.cat-pill').forEach((btn) => {
      btn.classList.toggle('active', !currentQuery && currentTab !== 'favs' && btn.dataset.cat === currentCategory);
    });
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === currentTab);
    });
    const showFilters = currentTab !== 'favs' && !currentQuery;
    filterBar.classList.toggle('hidden', !showFilters);
  }

  function renderContinueWatching() {
    if (currentTab !== 'new' || currentQuery || currentPage > 1 || currentGenre || currentYear) {
      continueSection.classList.add('hidden');
      return;
    }
    const hist = window.loadWatchHistory ? window.loadWatchHistory() : {};
    const entries = Object.entries(hist)
      .map(([url, data]) => ({ url, ...data }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 10);

    if (!entries.length) {
      continueSection.classList.add('hidden');
      return;
    }

    continueList.innerHTML = entries
      .map((item) => {
        const pct = item.duration ? Math.min(100, Math.round((item.time / item.duration) * 100)) : 0;
        return `
          <div class="continue-card" data-url="${escapeHtml(item.url)}">
            <div class="continue-poster">
              <img ${posterImgAttrs(item.poster, item.title)} />
              <div class="continue-bar"><i style="width:${pct}%"></i></div>
            </div>
            <div class="continue-title">${escapeHtml(item.title)}</div>
          </div>
        `;
      })
      .join('');

    continueList.querySelectorAll('.continue-card').forEach((el) => {
      el.addEventListener('click', () => openMovie(el.dataset.url));
    });

    continueSection.classList.remove('hidden');
  }

  function createMovieCard(movie) {
    const card = document.createElement('div');
    card.className = 'movie-card';
    const ratingHtml = movie.rating ? `<span class="rating-badge">★ ${escapeHtml(movie.rating)}</span>` : '';
    card.innerHTML = `
      <div class="movie-poster">
        <img ${posterImgAttrs(movie.poster, movie.title)} />
        <span class="poster-badge">${escapeHtml(movie.type || 'Фильм')}</span>
        ${ratingHtml}
        <div class="poster-play">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>
        </div>
      </div>
      <div class="movie-info">
        <div class="movie-title">${escapeHtml(movie.title)}</div>
        <div class="movie-meta">${escapeHtml(movie.misc || movie.year || '')}</div>
      </div>
    `;
    card.addEventListener('click', () => openMovie(movie.url));
    return card;
  }

  function renderGrid(items) {
    movieGrid.innerHTML = '';
    items.forEach((m) => movieGrid.appendChild(createMovieCard(m)));
    sectionCount.textContent = items.length ? `${currentPage}-bet • ${items.length} ta` : '';
  }

  function renderPagination() {
    if (currentTab === 'favs' || (currentPage === 1 && !hasNext) || loadedItems.length === 0) {
      paginationBar.classList.add('hidden');
      return;
    }

    pagePrev.disabled = currentPage <= 1;
    pageNext.disabled = !hasNext;

    const startPage = Math.max(1, currentPage - 2);
    const endPage = hasNext ? currentPage + 2 : currentPage;
    pageNumbers.innerHTML = '';

    for (let p = startPage; p <= endPage; p++) {
      const btn = document.createElement('button');
      btn.className = 'page-btn' + (p === currentPage ? ' active' : '');
      btn.textContent = String(p);
      btn.addEventListener('click', () => {
        if (p !== currentPage && !isLoading) {
          currentPage = p;
          loadCatalog({ scrollTop: true });
        }
      });
      pageNumbers.appendChild(btn);
    }

    paginationBar.classList.remove('hidden');
  }

  function renderFavs() {
    const favs = loadFavs();
    loadedItems = favs;
    hasNext = false;
    paginationBar.classList.add('hidden');
    loader.classList.add('hidden');
    continueSection.classList.add('hidden');
    syncCategoryAndNavUI();

    if (!favs.length) {
      movieGrid.innerHTML = '';
      sectionCount.textContent = '';
      emptyText.textContent = 'Hozircha saqlangan kinolar yo‘q ❤️';
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');
    renderGrid(favs);
    sectionCount.textContent = `${favs.length} ta`;
  }

  async function loadCatalog({ scrollTop = false } = {}) {
    if (isLoading) return;
    if (currentTab === 'favs') {
      renderFavs();
      return;
    }

    syncCategoryAndNavUI();
    updateFilterResetVisibility();
    isLoading = true;
    movieGrid.innerHTML = '';
    emptyState.classList.add('hidden');
    paginationBar.classList.add('hidden');
    loader.classList.remove('hidden');
    renderContinueWatching();

    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    try {
      let res;
      if (currentQuery) {
        res = await fetch(
          `/api/search?q=${encodeURIComponent(currentQuery)}&page=${currentPage}`
        );
      } else {
        const params = new URLSearchParams({
          category: currentCategory || 'new',
          page: String(currentPage),
        });
        if (currentGenre) params.set('genre', currentGenre);
        if (currentYear) params.set('year', currentYear);
        if (currentSort) params.set('sort', currentSort);
        res = await fetch(`/api/movies?${params.toString()}`);
      }

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const newItems = data.items || [];
      loadedItems = newItems;
      hasNext = Boolean(data.hasNext);

      if (loadedItems.length === 0) {
        sectionCount.textContent = '';
        emptyText.textContent = currentQuery
          ? `"${currentQuery}" bo‘yicha hech narsa topilmadi`
          : 'Bu filtr bo‘yicha kinolar topilmadi';
        emptyState.classList.remove('hidden');
      } else {
        emptyState.classList.add('hidden');
        renderGrid(loadedItems);
      }

      renderPagination();
    } catch (err) {
      sectionCount.textContent = '';
      emptyText.textContent = `Yuklashda xatolik: ${err.message}`;
      emptyState.classList.remove('hidden');
    } finally {
      isLoading = false;
      loader.classList.add('hidden');
    }
  }

  function selectCategory(cat) {
    currentCategory = cat;
    currentTab = ['new', 'filmy', 'serialy'].includes(cat) ? cat : 'new';
    currentQuery = '';
    searchInput.value = '';
    searchClear.classList.add('hidden');
    currentPage = 1;
    sectionTitle.textContent = CATEGORY_TITLES[cat] || CATEGORY_TITLES.new;
    loadCatalog({ scrollTop: true });
  }

  function switchTab(tab) {
    currentTab = tab;
    if (tab === 'search') {
      syncCategoryAndNavUI();
      sectionTitle.textContent = CATEGORY_TITLES.search;
      searchInput.focus();
      if (!currentQuery) {
        movieGrid.innerHTML = '';
        sectionCount.textContent = '';
        emptyText.textContent = 'Kino nomini yuqoriga yozib qidiring 🔍';
        emptyState.classList.remove('hidden');
        paginationBar.classList.add('hidden');
        continueSection.classList.add('hidden');
        return;
      }
      currentPage = 1;
      loadCatalog({ scrollTop: true });
      return;
    }

    if (tab === 'favs') {
      sectionTitle.textContent = CATEGORY_TITLES.favs;
      renderFavs();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    selectCategory(tab);
  }

  function renderEpisodesBar(detail) {
    const seasons = detail.activeStream?.seasons;
    if (!Array.isArray(seasons) || !seasons.length) {
      episodesBar.classList.add('hidden');
      episodesBar.innerHTML = '';
      return;
    }

    let selectedSeasonIdx = 0;
    let selectedEpIdx = 0;

    function draw() {
      const activeSeason = seasons[selectedSeasonIdx];
      const showSeasonTabs = seasons.length > 1;
      episodesBar.innerHTML = `
        ${
          showSeasonTabs
            ? `<div class="season-tabs">${seasons
                .map(
                  (s, si) =>
                    `<button class="season-chip${si === selectedSeasonIdx ? ' active' : ''}" data-sidx="${si}">${escapeHtml(s.season)}-mavsum</button>`
                )
                .join('')}</div>`
            : ''
        }
        <div class="episode-chips">${(activeSeason.episodes || [])
          .map(
            (ep, ei) =>
              `<button class="ep-chip${ei === selectedEpIdx ? ' active' : ''}" data-eidx="${ei}">${escapeHtml(ep.episode)}-qism</button>`
          )
          .join('')}</div>
      `;

      episodesBar.querySelectorAll('.season-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedSeasonIdx = Number(btn.dataset.sidx);
          selectedEpIdx = 0;
          const ep = seasons[selectedSeasonIdx]?.episodes?.[0];
          if (ep?.playUrl) {
            detail.activeStream.playUrl = ep.playUrl;
            player.playHls(ep.playUrl, {
              url: detail.url,
              title: `${detail.title} (${seasons[selectedSeasonIdx].season}-mavsum, ${ep.episode}-qism)`,
              poster: detail.poster,
            });
          }
          draw();
        });
      });

      episodesBar.querySelectorAll('.ep-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedEpIdx = Number(btn.dataset.eidx);
          const ep = activeSeason.episodes?.[selectedEpIdx];
          if (ep?.playUrl) {
            detail.activeStream.playUrl = ep.playUrl;
            player.playHls(ep.playUrl, {
              url: detail.url,
              title: `${detail.title} (${activeSeason.season}-mavsum, ${ep.episode}-qism)`,
              poster: detail.poster,
            });
          }
          draw();
        });
      });
    }

    draw();
    episodesBar.classList.remove('hidden');
  }

  function renderSourceChips(detail) {
    sourceSwitcher.innerHTML = '';

    const sources = [];
    if (detail.activeStream && detail.activeStream.playUrl) {
      sources.push({
        kind: 'hls',
        label: '⚡ HD Player (Reklamasiz)',
        url: detail.activeStream.playUrl,
      });
    }

    if (!sources.length) {
      sourceSwitcher.innerHTML = '<span style="color:#9aa3b8;font-size:13px;">Reklamasiz oqim mavjud emas</span>';
      return sources;
    }

    sources.forEach((src, i) => {
      const btn = document.createElement('button');
      btn.className = 'source-chip' + (i === activeSourceIdx ? ' active' : '');
      btn.textContent = src.label;
      btn.addEventListener('click', () => {
        activeSourceIdx = i;
        sourceSwitcher.querySelectorAll('.source-chip').forEach((c, ci) => {
          c.classList.toggle('active', ci === i);
        });
        player.playHls(detail.activeStream.playUrl, {
          url: detail.url,
          title: detail.title,
          poster: detail.poster,
        });
      });
      sourceSwitcher.appendChild(btn);
    });

    return sources;
  }

  function renderMovieDetails(detail) {
    const ratings = [];
    if (detail.imdb) ratings.push(`<span class="rating-pill imdb">IMDb ${escapeHtml(detail.imdb)}</span>`);
    if (detail.kp) ratings.push(`<span class="rating-pill kp">KP ${escapeHtml(detail.kp)}</span>`);

    const infoRows = Object.entries(detail.info || {})
      .filter(([k]) => !/рейтинг/i.test(k))
      .slice(0, 8)
      .map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`)
      .join('');

    movieDetails.innerHTML = `
      <div class="detail-header">
        <img class="detail-poster" ${posterImgAttrs(detail.poster, detail.title)} />
        <div class="detail-meta-col">
          <div class="detail-title">${escapeHtml(detail.title)}</div>
          ${detail.altTitle ? `<div class="detail-alt">${escapeHtml(detail.altTitle)}</div>` : ''}
          ${ratings.length ? `<div class="rating-row">${ratings.join('')}</div>` : ''}
        </div>
      </div>
      ${detail.description ? `<p class="detail-desc">${escapeHtml(detail.description)}</p>` : ''}
      ${infoRows ? `<table class="info-table">${infoRows}</table>` : ''}
    `;

    const rel = detail.related || [];
    if (rel.length) {
      relatedList.innerHTML = rel
        .map(
          (r) => `
          <div class="continue-card" data-url="${escapeHtml(r.url)}">
            <div class="continue-poster">
              <img ${posterImgAttrs(r.poster, r.title)} />
            </div>
            <div class="continue-title">${escapeHtml(r.title)}</div>
          </div>
        `
        )
        .join('');
      relatedList.querySelectorAll('.continue-card').forEach((el) => {
        el.addEventListener('click', () => openMovie(el.dataset.url));
      });
      relatedSection.classList.remove('hidden');
    } else {
      relatedSection.classList.add('hidden');
    }
  }

  async function openMovie(url) {
    if (!url) return;
    modal.classList.remove('hidden');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');

    if (tg?.BackButton) {
      try {
        tg.BackButton.show();
      } catch {}
    }

    modalTitle.textContent = 'Yuklanmoqda...';
    modalSubtitle.textContent = '';
    movieDetails.innerHTML = '';
    sourceSwitcher.innerHTML = '';
    episodesBar.classList.add('hidden');
    episodesBar.innerHTML = '';
    relatedSection.classList.add('hidden');
    player.destroy();
    player.setLoading(true, 'Kino ma’lumotlari olinmoqda...');

    try {
      const res = await fetch(`/api/movie?url=${encodeURIComponent(url)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const detail = await res.json();
      activeMovieDetail = detail;
      activeSourceIdx = 0;

      modalTitle.textContent = detail.title;
      modalSubtitle.textContent = detail.altTitle || detail.info?.['Дата выхода'] || '';
      updateFavButton();
      renderMovieDetails(detail);

      player.setLoading(true, 'Reklamasiz HD oqim ochilmoqda...');
      const dvPlayer = (detail.players || []).find((p) => p && isCollapsUrl(p.url));
      const clientStream = dvPlayer ? await extractDirectStreamClient(dvPlayer.url) : null;

      if (clientStream && clientStream.hlsUrl) {
        if (clientStream.ruTitle && /^[a-z0-9\s:.,'!?&()\-]+$/i.test(detail.title)) {
          detail.title = clientStream.ruTitle;
          modalTitle.textContent = detail.title;
          renderMovieDetails(detail);
        }
        detail.activeStream = {
          playUrl: clientStream.hlsUrl,
          seasons: clientStream.seasons,
        };
      } else if (detail.directStream && detail.directStream.proxiedUrl) {
        detail.activeStream = {
          playUrl: detail.directStream.proxiedUrl,
          seasons: Array.isArray(detail.directStream.seasons)
            ? detail.directStream.seasons.map((s) => ({
                ...s,
                episodes: (s.episodes || []).map((e) => ({
                  ...e,
                  playUrl: e.proxiedUrl || e.hlsUrl,
                })),
              }))
            : null,
        };
      } else {
        detail.activeStream = null;
      }

      renderEpisodesBar(detail);
      const sources = renderSourceChips(detail);
      const retryBtn = document.getElementById('btn-switch-fallback');
      if (sources.length > 0 && detail.activeStream?.playUrl) {
        if (retryBtn) retryBtn.classList.remove('hidden');
        player.playHls(detail.activeStream.playUrl, {
          url: detail.url,
          title: detail.title,
          poster: detail.poster,
        });
      } else {
        if (retryBtn) retryBtn.classList.add('hidden');
        player.showError('Ushbu kino uchun reklamasiz oqim topilmadi.');
      }
    } catch (err) {
      modalTitle.textContent = 'Xatolik';
      player.showError(`Yuklab bo‘lmadi: ${err.message}`);
    }
  }

  function closeModal() {
    player.destroy();
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('modal-open');
    if (tg?.BackButton) {
      try {
        tg.BackButton.hide();
      } catch {}
    }
    renderContinueWatching();
  }

  // Event bindings
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  categoryStrip.querySelectorAll('.cat-pill').forEach((btn) => {
    btn.addEventListener('click', () => selectCategory(btn.dataset.cat));
  });

  filterGenre.addEventListener('change', () => {
    currentGenre = filterGenre.value;
    currentPage = 1;
    loadCatalog({ scrollTop: true });
  });

  filterYear.addEventListener('change', () => {
    currentYear = filterYear.value;
    currentPage = 1;
    loadCatalog({ scrollTop: true });
  });

  filterSort.addEventListener('change', () => {
    currentSort = filterSort.value;
    currentPage = 1;
    loadCatalog({ scrollTop: true });
  });

  filterReset.addEventListener('click', () => {
    currentGenre = '';
    currentYear = '';
    currentSort = 'newest';
    filterGenre.value = '';
    filterYear.value = '';
    filterSort.value = 'newest';
    currentPage = 1;
    loadCatalog({ scrollTop: true });
  });

  pagePrev.addEventListener('click', () => {
    if (currentPage > 1 && !isLoading) {
      currentPage -= 1;
      loadCatalog({ scrollTop: true });
    }
  });

  pageNext.addEventListener('click', () => {
    if (hasNext && !isLoading) {
      currentPage += 1;
      loadCatalog({ scrollTop: true });
    }
  });

  modalBack.addEventListener('click', closeModal);
  if (tg?.BackButton) {
    tg.BackButton.onClick(() => {
      if (!modal.classList.contains('hidden')) closeModal();
    });
  }

  btnFav.addEventListener('click', () => {
    if (activeMovieDetail) {
      toggleFav({
        url: activeMovieDetail.url,
        title: activeMovieDetail.title,
        poster: activeMovieDetail.poster,
        type: 'Фильм',
        misc: activeMovieDetail.info?.['Дата выхода'] || '',
        rating: activeMovieDetail.imdb || activeMovieDetail.kp || '',
      });
    }
  });

  btnRefresh.addEventListener('click', () => loadCatalog({ scrollTop: false }));

  btnClearHistory.addEventListener('click', () => {
    if (window.clearWatchHistory) window.clearWatchHistory();
    renderContinueWatching();
  });

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    const val = searchInput.value.trim();
    searchClear.classList.toggle('hidden', !val);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      currentQuery = val;
      currentPage = 1;
      if (val) {
        sectionTitle.textContent = `🔍 "${val}"`;
        loadCatalog({ scrollTop: true });
      } else {
        selectCategory(currentCategory || 'new');
      }
    }, 450);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(searchTimer);
      const val = searchInput.value.trim();
      if (val) {
        currentQuery = val;
        currentPage = 1;
        sectionTitle.textContent = `🔍 "${val}"`;
        searchInput.blur();
        loadCatalog({ scrollTop: true });
      }
    }
  });

  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    currentQuery = '';
    searchClear.classList.add('hidden');
    currentPage = 1;
    selectCategory(currentCategory || 'new');
  });

  // Initial load + deep-link support (?movie=... or ?cat=...)
  const params = new URLSearchParams(window.location.search);
  const initialCat = params.get('cat');
  const initialMovie = params.get('movie');

  if (initialCat && ['new', 'filmy', 'serialy', 'multfilmy', 'anime', 'top'].includes(initialCat)) {
    selectCategory(initialCat);
  } else {
    loadCatalog({ scrollTop: false });
  }

  if (initialMovie) {
    setTimeout(() => openMovie(initialMovie), 150);
  }
})();
