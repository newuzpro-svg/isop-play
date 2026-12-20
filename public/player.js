(function () {
  const PROGRESS_KEY = 'hdrezka_watch_progress_v1';

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function loadAllProgress() {
    try {
      return JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}');
    } catch {
      return {};
    }
  }

  function saveProgress(movieUrl, data) {
    try {
      const all = loadAllProgress();
      all[movieUrl] = { ...data, updatedAt: Date.now() };
      // Keep latest 30 entries
      const keys = Object.keys(all).sort((a, b) => (all[b].updatedAt || 0) - (all[a].updatedAt || 0));
      const trimmed = {};
      keys.slice(0, 30).forEach((k) => (trimmed[k] = all[k]));
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(trimmed));
    } catch {}
  }

  class CinemaPlayer {
    constructor(onFallbackRequest) {
      this.onFallbackRequest = onFallbackRequest;
      this.hls = null;
      this.mode = 'hls'; // 'hls' | 'iframe'
      this.currentMovie = null;
      this.hideTimer = null;
      this.isSeeking = false;
      this.lastSaveAt = 0;
      this.lastTapTime = 0;
      this.lastTapSide = '';
      this.fitMode = 'contain';
      this.pendingResumeTime = 0;

      this.shell = document.getElementById('player-shell');
      this.video = document.getElementById('video-el');
      this.iframe = document.getElementById('iframe-el');
      this.controls = document.getElementById('player-controls');
      this.loading = document.getElementById('player-loading');
      this.loadingText = document.getElementById('player-loading-text');
      this.errorBox = document.getElementById('player-error');
      this.errorText = document.getElementById('player-error-text');
      this.popover = document.getElementById('player-popover');
      this.badge = document.getElementById('player-badge');

      this.btnPlay = document.getElementById('ctrl-play');
      this.iconPlay = document.getElementById('icon-play');
      this.iconPause = document.getElementById('icon-pause');
      this.btnRew = document.getElementById('ctrl-rew');
      this.btnFwd = document.getElementById('ctrl-fwd');
      this.btnMute = document.getElementById('ctrl-mute');
      this.iconVol = document.getElementById('icon-vol');
      this.iconMuted = document.getElementById('icon-muted');
      this.btnSpeed = document.getElementById('ctrl-speed');
      this.btnQuality = document.getElementById('ctrl-quality');
      this.btnAudio = document.getElementById('ctrl-audio');
      this.btnFit = document.getElementById('ctrl-fit');
      this.btnPip = document.getElementById('ctrl-pip');
      this.btnFs = document.getElementById('ctrl-fullscreen');
      this.btnFallback = document.getElementById('btn-switch-fallback');

      this.seekBar = document.getElementById('seek-bar');
      this.seekPlayed = document.getElementById('seek-played');
      this.seekBuffered = document.getElementById('seek-buffered');
      this.seekThumb = document.getElementById('seek-thumb');
      this.timeCurrent = document.getElementById('time-current');
      this.timeTotal = document.getElementById('time-total');

      this.rippleLeft = document.getElementById('seek-feedback-left');
      this.rippleRight = document.getElementById('seek-feedback-right');

      this.resumeToast = document.getElementById('resume-toast');
      this.resumeText = document.getElementById('resume-text');
      this.btnResumeYes = document.getElementById('btn-resume-yes');
      this.btnResumeNo = document.getElementById('btn-resume-no');

      this.bindEvents();
    }

    bindEvents() {
      this.btnPlay.addEventListener('click', (e) => {
        e.stopPropagation();
        this.togglePlay();
      });

      this.btnRew.addEventListener('click', (e) => {
        e.stopPropagation();
        this.seekBy(-10);
      });

      this.btnFwd.addEventListener('click', (e) => {
        e.stopPropagation();
        this.seekBy(10);
      });

      this.btnMute.addEventListener('click', (e) => {
        e.stopPropagation();
        this.video.muted = !this.video.muted;
        this.updateMuteUI();
      });

      this.btnFit.addEventListener('click', (e) => {
        e.stopPropagation();
        this.fitMode = this.fitMode === 'contain' ? 'cover' : 'contain';
        this.video.className = `fit-${this.fitMode}`;
        this.btnFit.textContent = this.fitMode === 'contain' ? 'Mos' : 'To‘la';
      });

      this.btnPip.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          if (document.pictureInPictureElement) {
            await document.exitPictureInPicture();
          } else if (this.video.requestPictureInPicture) {
            await this.video.requestPictureInPicture();
          } else if (this.video.webkitSetPresentationMode) {
            const next = this.video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture';
            this.video.webkitSetPresentationMode(next);
          }
        } catch {}
      });

      this.btnFs.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleFullscreen();
      });

      this.btnSpeed.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openSpeedMenu();
      });

      this.btnQuality.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openQualityMenu();
      });

      this.btnAudio.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openAudioMenu();
      });

      this.btnFallback.addEventListener('click', () => {
        if (this.onFallbackRequest) this.onFallbackRequest();
      });

      this.btnResumeYes.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.pendingResumeTime > 0) {
          this.video.currentTime = this.pendingResumeTime;
          this.video.play().catch(() => {});
        }
        this.resumeToast.classList.add('hidden');
      });

      this.btnResumeNo.addEventListener('click', (e) => {
        e.stopPropagation();
        this.video.currentTime = 0;
        this.resumeToast.classList.add('hidden');
        this.video.play().catch(() => {});
      });

      // Video events
      this.video.addEventListener('play', () => {
        this.iconPlay.classList.add('hidden');
        this.iconPause.classList.remove('hidden');
        this.scheduleHide();
      });

      this.video.addEventListener('pause', () => {
        this.iconPlay.classList.remove('hidden');
        this.iconPause.classList.add('hidden');
        this.showControls();
        this.persistProgress(true);
      });

      this.video.addEventListener('waiting', () => {
        if (this.mode === 'hls') this.setLoading(true, 'Buferlanmoqda...');
      });

      this.video.addEventListener('canplay', () => {
        this.setLoading(false);
        this.updateDurationUI();
      });

      this.video.addEventListener('playing', () => {
        this.setLoading(false);
        this.errorBox.classList.add('hidden');
      });

      this.video.addEventListener('timeupdate', () => {
        if (!this.isSeeking) this.updateProgressUI();
        this.persistProgress(false);
      });

      this.video.addEventListener('progress', () => this.updateBufferedUI());
      this.video.addEventListener('loadedmetadata', () => {
        this.updateDurationUI();
        this.checkPipSupport();
        this.maybeShowResumePrompt();
      });

      this.video.addEventListener('error', () => {
        if (this.mode === 'hls' && this.video.currentSrc) {
          this.showError('Asosiy video oqimda xatolik yuz berdi.');
        }
      });

      // Seek bar pointer handling (works smoothly on Android & iOS touch + mouse)
      const handleSeekEvent = (clientX) => {
        const rect = this.seekBar.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        this.applySeekVisual(ratio);
        if (Number.isFinite(this.video.duration) && this.video.duration > 0) {
          this.video.currentTime = ratio * this.video.duration;
          this.timeCurrent.textContent = formatTime(this.video.currentTime);
        }
      };

      this.seekBar.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.isSeeking = true;
        this.seekBar.setPointerCapture(e.pointerId);
        handleSeekEvent(e.clientX);
        this.showControls();
      });

      this.seekBar.addEventListener('pointermove', (e) => {
        if (!this.isSeeking) return;
        handleSeekEvent(e.clientX);
      });

      const endSeek = (e) => {
        if (!this.isSeeking) return;
        this.isSeeking = false;
        try {
          this.seekBar.releasePointerCapture(e.pointerId);
        } catch {}
        this.scheduleHide();
      };
      this.seekBar.addEventListener('pointerup', endSeek);
      this.seekBar.addEventListener('pointercancel', endSeek);

      // Tap / Double-tap on player shell
      this.shell.addEventListener('click', (e) => {
        if (this.mode !== 'hls') return;
        if (!this.popover.classList.contains('hidden')) {
          this.popover.classList.add('hidden');
          return;
        }
        if (e.target.closest('button') || e.target.closest('.seek-bar') || e.target.closest('.resume-toast')) {
          return;
        }

        const now = Date.now();
        const rect = this.shell.getBoundingClientRect();
        const xRatio = (e.clientX - rect.left) / rect.width;
        const side = xRatio < 0.35 ? 'left' : xRatio > 0.65 ? 'right' : 'center';

        if (side !== 'center' && side === this.lastTapSide && now - this.lastTapTime < 280) {
          this.lastTapTime = 0;
          this.seekBy(side === 'left' ? -10 : 10, true);
          return;
        }

        this.lastTapTime = now;
        this.lastTapSide = side;

        if (this.shell.classList.contains('controls-hidden')) {
          this.showControls();
          this.scheduleHide();
        } else {
          this.hideControls();
        }
      });

      // Orientation unlock on fullscreen exit
      document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement && screen.orientation && screen.orientation.unlock) {
          try {
            screen.orientation.unlock();
          } catch {}
        }
      });
    }

    checkPipSupport() {
      const supported =
        (document.pictureInPictureEnabled && typeof this.video.requestPictureInPicture === 'function') ||
        typeof this.video.webkitSetPresentationMode === 'function';
      this.btnPip.classList.toggle('hidden', !supported);
    }

    setLoading(show, text = 'Video yuklanmoqda...') {
      this.loadingText.textContent = text;
      this.loading.classList.toggle('hidden', !show);
    }

    showError(msg) {
      this.setLoading(false);
      this.errorText.textContent = msg;
      this.errorBox.classList.remove('hidden');
    }

    showControls() {
      this.shell.classList.remove('controls-hidden');
      clearTimeout(this.hideTimer);
    }

    hideControls() {
      if (this.video.paused) return;
      this.shell.classList.add('controls-hidden');
      this.popover.classList.add('hidden');
    }

    scheduleHide() {
      clearTimeout(this.hideTimer);
      if (this.video.paused) return;
      this.hideTimer = setTimeout(() => this.hideControls(), 3200);
    }

    togglePlay() {
      if (this.video.paused) {
        this.video.play().catch(() => {});
      } else {
        this.video.pause();
      }
      this.scheduleHide();
    }

    seekBy(delta, showRipple = false) {
      if (!Number.isFinite(this.video.duration)) return;
      const target = Math.max(0, Math.min(this.video.duration, this.video.currentTime + delta));
      this.video.currentTime = target;
      this.updateProgressUI();

      if (showRipple) {
        const el = delta < 0 ? this.rippleLeft : this.rippleRight;
        el.classList.remove('hidden');
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.add('hidden'), 480);
      }

      if (window.Telegram?.WebApp?.HapticFeedback) {
        try {
          window.Telegram.WebApp.HapticFeedback.impactOccurred('light');
        } catch {}
      }
      this.scheduleHide();
    }

    updateMuteUI() {
      this.iconVol.classList.toggle('hidden', this.video.muted);
      this.iconMuted.classList.toggle('hidden', !this.video.muted);
    }

    updateDurationUI() {
      this.timeTotal.textContent = formatTime(this.video.duration);
    }

    applySeekVisual(ratio) {
      const pct = `${(ratio * 100).toFixed(2)}%`;
      this.seekPlayed.style.width = pct;
      this.seekThumb.style.left = pct;
    }

    updateProgressUI() {
      const dur = this.video.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      const ratio = this.video.currentTime / dur;
      this.applySeekVisual(ratio);
      this.timeCurrent.textContent = formatTime(this.video.currentTime);
    }

    updateBufferedUI() {
      const dur = this.video.duration;
      if (!Number.isFinite(dur) || dur <= 0 || this.video.buffered.length === 0) return;
      const end = this.video.buffered.end(this.video.buffered.length - 1);
      this.seekBuffered.style.width = `${Math.min(100, (end / dur) * 100).toFixed(2)}%`;
    }

    async toggleFullscreen() {
      try {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
          return;
        }

        // iOS Safari native fullscreen video
        if (this.video.webkitEnterFullscreen && !this.shell.requestFullscreen) {
          this.video.webkitEnterFullscreen();
          return;
        }

        const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
        if (isIOS && this.video.webkitEnterFullscreen) {
          this.video.webkitEnterFullscreen();
          return;
        }

        if (this.shell.requestFullscreen) {
          await this.shell.requestFullscreen();
        } else if (this.shell.webkitRequestFullscreen) {
          this.shell.webkitRequestFullscreen();
        }

        // Android landscape orientation lock
        if (screen.orientation && screen.orientation.lock) {
          try {
            await screen.orientation.lock('landscape');
          } catch {}
        }
      } catch {}
    }

    openPopover(title, options, onSelect) {
      this.popover.innerHTML = `<div class="popover-title">${title}</div>`;
      options.forEach((opt) => {
        const btn = document.createElement('button');
        btn.className = 'popover-opt' + (opt.active ? ' active' : '');
        btn.textContent = opt.label;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          onSelect(opt.value);
          this.popover.classList.add('hidden');
          this.scheduleHide();
        });
        this.popover.appendChild(btn);
      });
      this.popover.classList.remove('hidden');
    }

    openSpeedMenu() {
      const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      this.openPopover(
        'Tezlik',
        speeds.map((s) => ({
          label: `${s}x`,
          value: s,
          active: Math.abs(this.video.playbackRate - s) < 0.01,
        })),
        (val) => {
          this.video.playbackRate = val;
          this.btnSpeed.textContent = `${val}x`;
        }
      );
    }

    openQualityMenu() {
      if (!this.hls || !this.hls.levels || !this.hls.levels.length) return;
      const opts = [
        { label: 'Auto', value: -1, active: this.hls.currentLevel === -1 },
        ...this.hls.levels.map((lvl, i) => ({
          label: lvl.height ? `${lvl.height}p` : `Daraja ${i + 1}`,
          value: i,
          active: this.hls.currentLevel === i,
        })),
      ];
      this.openPopover('Sifat', opts, (val) => {
        this.hls.currentLevel = val;
        this.btnQuality.textContent = val === -1 ? 'Auto' : `${this.hls.levels[val].height || ''}p`;
      });
    }

    openAudioMenu() {
      if (!this.hls || !this.hls.audioTracks || this.hls.audioTracks.length < 2) return;
      const opts = this.hls.audioTracks.map((tr, i) => ({
        label: tr.name || tr.lang || `Audio ${i + 1}`,
        value: i,
        active: this.hls.audioTrack === i,
      }));
      this.openPopover('Ovoz trek', opts, (val) => {
        this.hls.audioTrack = val;
      });
    }

    maybeShowResumePrompt() {
      if (!this.currentMovie || !Number.isFinite(this.video.duration)) return;
      const all = loadAllProgress();
      const saved = all[this.currentMovie.url];
      if (!saved || !saved.time || saved.time < 25) return;
      if (saved.time > this.video.duration - 25) return;

      this.pendingResumeTime = saved.time;
      this.resumeText.textContent = `${formatTime(saved.time)} dan davom ettirilsinmi?`;
      this.resumeToast.classList.remove('hidden');
    }

    persistProgress(force) {
      if (!this.currentMovie || this.mode !== 'hls') return;
      const now = Date.now();
      if (!force && now - this.lastSaveAt < 5000) return;
      const dur = this.video.duration;
      const cur = this.video.currentTime;
      if (!Number.isFinite(dur) || dur < 30 || cur < 5) return;

      this.lastSaveAt = now;
      saveProgress(this.currentMovie.url, {
        title: this.currentMovie.title,
        poster: this.currentMovie.poster,
        time: Math.floor(cur),
        duration: Math.floor(dur),
      });
    }

    playHls(hlsUrl, movie) {
      this.destroy();
      this.mode = 'hls';
      this.currentMovie = movie;
      this.pendingResumeTime = 0;

      this.iframe.classList.add('hidden');
      this.iframe.src = 'about:blank';
      this.video.classList.remove('hidden');
      this.video.className = `fit-${this.fitMode}`;
      this.controls.classList.remove('hidden');
      this.errorBox.classList.add('hidden');
      this.resumeToast.classList.add('hidden');
      this.btnQuality.classList.add('hidden');
      this.btnAudio.classList.add('hidden');
      this.badge.textContent = 'HLS';
      this.setLoading(true, 'Video yuklanmoqda...');
      this.showControls();

      // Use native HLS on iOS Safari for best performance & AirPlay
      const isNativeHls =
        this.video.canPlayType('application/vnd.apple.mpegurl') !== '' &&
        /iPhone|iPad|iPod|Safari/i.test(navigator.userAgent) &&
        !/Chrome|Android/i.test(navigator.userAgent);

      if (window.Hls && Hls.isSupported() && !isNativeHls) {
        this.hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          startLevel: -1,
        });

        this.hls.loadSource(hlsUrl);
        this.hls.attachMedia(this.video);

        this.hls.on(Hls.Events.MANIFEST_PARSED, () => {
          this.setLoading(false);
          if (this.hls.levels && this.hls.levels.length > 1) {
            this.btnQuality.classList.remove('hidden');
            this.btnQuality.textContent = 'Auto';
          }
          if (this.hls.audioTracks && this.hls.audioTracks.length > 1) {
            this.btnAudio.classList.remove('hidden');
          }
          this.video.play().catch(() => {});
        });

        this.hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
          if (this.hls && this.hls.audioTracks && this.hls.audioTracks.length > 1) {
            this.btnAudio.classList.remove('hidden');
          }
        });

        this.hls.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) {
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              this.hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              this.hls.recoverMediaError();
            } else {
              this.showError('Asosiy HLS oqim ishlamadi.');
            }
          }
        });
      } else if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
        this.video.src = hlsUrl;
        this.video.load();
        this.video.play().catch(() => {});
      } else {
        this.showError('Brauzeringiz HLS formatni qo‘llab-quvvatlamaydi.');
      }
    }

    playIframe(embedUrl, label = 'Zaxira player') {
      this.destroy();
      this.mode = 'iframe';
      this.video.classList.add('hidden');
      this.controls.classList.add('hidden');
      this.errorBox.classList.add('hidden');
      this.resumeToast.classList.add('hidden');
      this.setLoading(false);
      this.badge.textContent = label;
      this.iframe.classList.remove('hidden');
      this.iframe.src = embedUrl;
    }

    destroy() {
      clearTimeout(this.hideTimer);
      this.persistProgress(true);
      if (this.hls) {
        try {
          this.hls.destroy();
        } catch {}
        this.hls = null;
      }
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
      this.iframe.src = 'about:blank';
      this.applySeekVisual(0);
      this.seekBuffered.style.width = '0%';
      this.timeCurrent.textContent = '00:00';
      this.timeTotal.textContent = '00:00';
      this.popover.classList.add('hidden');
    }
  }

  window.CinemaPlayer = CinemaPlayer;
  window.loadWatchHistory = loadAllProgress;
  window.clearWatchHistory = () => localStorage.removeItem(PROGRESS_KEY);
})();
