// Unified native player controller (Android ExoPlayer / iOS AVPlayer + Embed fallback)
// with quality switching, audio-only mode, bilingual subtitles, chapters, and mini-player.
const player = (() => {
  let currentVideo = null;
  let currentDetail = null;
  let streams = [];
  let activeQuality = 'auto';
  let audioOnly = false;
  let playing = false;
  let buffering = false;
  let positionSec = 0;
  let durationSec = 0;
  let speed = 1;
  let fullscreen = false;
  let minimized = false;
  let usingEmbed = false;
  let sourceEngine = '';
  let loadSeq = 0;
  let lastSavedTick = 0;
  let pollTimer = null;

  // Subtitle state
  let subtitleTracks = [];
  let activeTrackIndex = -1;
  let primaryCues = [];
  let secondaryCues = [];
  let subtitleVisible = true;
  let bilingual = true;

  const hooks = new Set();
  function notify(type, payload) {
    for (const fn of hooks) {
      try { fn(type, payload || snapshot()); } catch {}
    }
  }

  function snapshot() {
    return {
      video: currentVideo,
      detail: currentDetail,
      streams,
      activeQuality,
      audioOnly,
      playing,
      buffering,
      positionSec,
      durationSec,
      speed,
      fullscreen,
      minimized,
      usingEmbed,
      sourceEngine,
      subtitleTracks,
      activeTrackIndex,
      subtitleVisible,
      bilingual,
      activeCue: subtitleVisible ? ytSubtitles.activeAt(primaryCues, bilingual ? secondaryCues : null, positionSec) : null
    };
  }

  function applyPrefs() {
    const p = library.getState().prefs;
    speed = Number(p.defaultSpeed) || 1;
    subtitleVisible = !!p.subtitleEnabled;
    bilingual = !!p.bilingualEnabled;
  }

  async function loadSubtitles(tracks) {
    subtitleTracks = Array.isArray(tracks) ? tracks : [];
    primaryCues = [];
    secondaryCues = [];
    activeTrackIndex = -1;
    if (!subtitleTracks.length || !subtitleVisible) {
      notify('subtitles');
      return;
    }
    const prefs = library.getState().prefs;
    const picked = ytSubtitles.pickDefaultTrack(subtitleTracks, prefs.subtitleLang || 'zh');
    if (!picked) { notify('subtitles'); return; }
    activeTrackIndex = subtitleTracks.indexOf(picked);
    await fetchSubtitleTrack(activeTrackIndex);
  }

  async function fetchSubtitleTrack(index) {
    primaryCues = [];
    secondaryCues = [];
    activeTrackIndex = index;
    if (index < 0 || index >= subtitleTracks.length) {
      notify('subtitles');
      return;
    }
    const track = subtitleTracks[index];
    const mySeq = loadSeq;
    try {
      const res = await platform.feed({
        kind: 'subtitle',
        url: track.baseUrl,
        tlang: ''
      });
      if (mySeq !== loadSeq) return;
      primaryCues = ytSubtitles.parseAuto(res && (res.body || res.data));

      const wantsBilingual = bilingual && !/^zh/i.test(track.lang || '');
      if (wantsBilingual) {
        const zhRes = await platform.feed({
          kind: 'subtitle',
          url: track.baseUrl,
          tlang: 'zh-Hans'
        });
        if (mySeq !== loadSeq) return;
        secondaryCues = ytSubtitles.parseAuto(zhRes && (zhRes.body || zhRes.data));
      }
    } catch {
      primaryCues = [];
      secondaryCues = [];
    }
    notify('subtitles');
  }

  async function selectSubtitle(index, toggleBilingual) {
    if (typeof toggleBilingual === 'boolean') {
      bilingual = toggleBilingual;
      library.updatePrefs({ bilingualEnabled: bilingual });
    }
    if (index === -1) {
      subtitleVisible = false;
      activeTrackIndex = -1;
      primaryCues = [];
      secondaryCues = [];
      library.updatePrefs({ subtitleEnabled: false });
      notify('subtitles');
      return;
    }
    subtitleVisible = true;
    library.updatePrefs({ subtitleEnabled: true });
    await fetchSubtitleTrack(index);
  }

  function startPoll() {
    stopPoll();
    if (usingEmbed) return;
    pollTimer = setInterval(async () => {
      if (!currentVideo || usingEmbed) return;
      try {
        const st = await platform.playback({ action: 'state' });
        if (!st || (st.error && !st.videoId)) return;
        handleNativeState(st);
      } catch {}
    }, 500);
  }

  function stopPoll() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  function handleNativeState(st) {
    if (!st || !currentVideo) return;
    if (st.videoId && st.videoId !== currentVideo.id) return;
    if (typeof st.playing === 'boolean') playing = st.playing;
    if (typeof st.buffering === 'boolean') buffering = st.buffering;
    if (typeof st.positionSec === 'number' && Number.isFinite(st.positionSec)) positionSec = Math.max(0, st.positionSec);
    if (typeof st.durationSec === 'number' && st.durationSec > 0) durationSec = st.durationSec;
    if (typeof st.speed === 'number' && st.speed > 0) speed = st.speed;
    if (typeof st.fullscreen === 'boolean') fullscreen = st.fullscreen;
    if (st.quality) activeQuality = st.quality;
    if (st.engine) sourceEngine = st.engine;
    if (st.error) {
      buffering = false;
      playing = false;
      sourceEngine = '播放异常: ' + st.error;
    }

    const now = Date.now();
    if (now - lastSavedTick > 5000 && positionSec > 3) {
      lastSavedTick = now;
      library.recordWatch(currentVideo, positionSec, durationSec);
    }
    notify('tick');

    if (st.ended) {
      library.recordWatch(currentVideo, 0, durationSec);
      const next = library.nextInQueue(currentVideo.id);
      if (next) open(next);
    }
  }

  platform.onNativeEvent((ev, data) => {
    if (ev === 'playback') handleNativeState(data);
    if (ev === 'playbackAction') {
      if (data.action === 'next') playNext();
      else if (data.action === 'prev') playPrev();
      else if (data.action === 'close') close();
    }
  });

  async function open(video, options = {}) {
    if (!video || !video.id) return;
    applyPrefs();
    const mySeq = ++loadSeq;
    currentVideo = Object.assign({}, video);
    currentDetail = null;
    streams = [];
    primaryCues = [];
    secondaryCues = [];
    subtitleTracks = [];
    activeTrackIndex = -1;
    usingEmbed = false;
    sourceEngine = '解析中...';
    buffering = true;
    playing = false;
    minimized = false;
    audioOnly = !!options.audioOnly;
    positionSec = options.offline ? 0 : library.getResumeSec(video.id);
    durationSec = Number(video.durationSec) || 0;
    notify('open');

    const prefs = library.getState().prefs;

    // 1. Offline local file playback
    if (options.offline && options.localFile) {
      sourceEngine = '离线本地';
      try {
        const res = await platform.playback({
          action: 'playLocal',
          videoId: video.id,
          file: options.localFile,
          title: video.title || '',
          author: video.author || '',
          thumb: video.thumb || '',
          speed,
          bgPlay: !!prefs.bgPlay,
          autoPip: !!prefs.autoPip
        });
        if (mySeq !== loadSeq) return;
        if (res && res.ok) {
          playing = true;
          buffering = false;
          startPoll();
          notify('ready');
          return;
        }
        buffering = false;
        playing = false;
        sourceEngine = '离线播放失败: ' + ((res && res.error) || '文件不可用');
        notify('state');
        return;
      } catch (e) {
        if (mySeq !== loadSeq) return;
        buffering = false;
        playing = false;
        sourceEngine = '离线播放异常: ' + (e && e.message || '');
        notify('state');
        return;
      }
    }

    // 2. Parallel: start native stream resolve/play AND fetch detail (description, chapters, comments, related, subtitles)
    const playPromise = platform.playback({
      action: 'play',
      videoId: video.id,
      quality: options.quality || prefs.defaultQuality || '1080',
      audioOnly,
      startSec: positionSec,
      speed,
      title: video.title || '',
      author: video.author || '',
      thumb: video.thumb || '',
      bgPlay: !!prefs.bgPlay,
      autoPip: !!prefs.autoPip
    }).catch(err => ({ ok: false, error: err && err.message || 'playback' }));

    const detailPromise = platform.feed({ kind: 'detail', videoId: video.id })
      .then(detailRaw => {
        if (mySeq !== loadSeq || !detailRaw || detailRaw.error) return;
        const parsed = ytParser.parseVideoDetail(detailRaw.next || detailRaw, detailRaw.player || null, video.id);
        currentDetail = parsed;
        currentVideo = Object.assign({}, currentVideo, parsed.video, {
          title: parsed.video.title || currentVideo.title,
          author: parsed.video.author || currentVideo.author,
          channelId: parsed.video.channelId || currentVideo.channelId
        });
        if (parsed.video.durationSec > 0 && !durationSec) durationSec = parsed.video.durationSec;
        library.recordWatch(currentVideo, positionSec, durationSec);
        if (parsed.subtitles.length && !subtitleTracks.length) {
          loadSubtitles(parsed.subtitles);
        }
        notify('detail');
      })
      .catch(() => {});

    const playRes = await playPromise;
    if (mySeq !== loadSeq) return;

    if (playRes && playRes.ok) {
      streams = Array.isArray(playRes.qualities) ? playRes.qualities : [];
      activeQuality = playRes.quality || prefs.defaultQuality || 'auto';
      sourceEngine = playRes.engine || 'InnerTube 直连';
      if (playRes.durationSec > 0) durationSec = playRes.durationSec;
      playing = true;
      buffering = false;
      startPoll();
      if (!subtitleTracks.length && Array.isArray(playRes.subtitles) && playRes.subtitles.length) {
        loadSubtitles(playRes.subtitles);
      }
      notify('ready');
    } else {
      // L3 fallback: privacy-enhanced embed player
      usingEmbed = true;
      buffering = false;
      playing = true;
      sourceEngine = '无痕嵌入兜底 (' + (playRes && playRes.error || '回退') + ')';
      notify('embed');
    }

    await detailPromise;
    if (mySeq === loadSeq && !currentDetail) {
      library.recordWatch(currentVideo, positionSec, durationSec);
    }
  }

  async function togglePlay() {
    if (!currentVideo || usingEmbed) return;
    const res = await platform.playback({ action: playing ? 'pause' : 'resume' }).catch(() => null);
    if (res && typeof res.playing === 'boolean') playing = res.playing;
    else playing = !playing;
    notify('state');
  }

  async function seekTo(sec) {
    if (!currentVideo || usingEmbed) return;
    const target = Math.max(0, Math.min(durationSec || 86400, Number(sec) || 0));
    positionSec = target;
    notify('tick');
    await platform.playback({ action: 'seek', sec: target }).catch(() => {});
  }

  async function seekBy(deltaSec) {
    await seekTo(positionSec + deltaSec);
  }

  async function setSpeed(rate) {
    speed = Number(rate) || 1;
    library.updatePrefs({ defaultSpeed: speed });
    if (!usingEmbed) await platform.playback({ action: 'speed', rate: speed }).catch(() => {});
    notify('state');
  }

  async function switchQuality(q, isAudioOnly = false) {
    if (!currentVideo) return;
    activeQuality = q;
    audioOnly = !!isAudioOnly;
    buffering = true;
    notify('state');
    const res = await platform.playback({
      action: 'quality',
      quality: q,
      audioOnly,
      startSec: positionSec
    }).catch(() => null);
    buffering = false;
    if (res && res.ok) {
      if (res.quality) activeQuality = res.quality;
      if (res.engine) sourceEngine = res.engine;
      usingEmbed = false;
    }
    notify('state');
  }

  async function setBounds(rect, visible) {
    if (!platform.mobile || usingEmbed) return;
    await platform.playback({
      action: 'bounds',
      visible: !!visible,
      x: Math.round(rect ? rect.left : 0),
      y: Math.round(rect ? rect.top : 0),
      w: Math.round(rect ? rect.width : 0),
      h: Math.round(rect ? rect.height : 0),
      dpr: window.devicePixelRatio || 1
    }).catch(() => {});
  }

  async function toggleFullscreen() {
    fullscreen = !fullscreen;
    if (!usingEmbed) await platform.playback({ action: 'fullscreen', enabled: fullscreen }).catch(() => {});
    notify('fullscreen');
  }

  async function enterPip() {
    if (!currentVideo || usingEmbed) return;
    await platform.playback({ action: 'pip' }).catch(() => {});
  }

  function minimize() {
    if (!currentVideo) return;
    minimized = true;
    setBounds(null, false);
    notify('minimize');
  }

  function expand() {
    if (!currentVideo) return;
    minimized = false;
    notify('expand');
  }

  async function close() {
    stopPoll();
    loadSeq++;
    if (currentVideo && positionSec > 3) {
      library.recordWatch(currentVideo, positionSec, durationSec);
    }
    currentVideo = null;
    currentDetail = null;
    streams = [];
    playing = false;
    minimized = false;
    fullscreen = false;
    usingEmbed = false;
    await platform.playback({ action: 'stop' }).catch(() => {});
    notify('close');
  }

  function playNext() {
    if (!currentVideo) return;
    const next = library.nextInQueue(currentVideo.id)
      || (currentDetail && currentDetail.related && currentDetail.related[0]);
    if (next) open(next);
  }

  function playPrev() {
    if (!currentVideo) return;
    const prev = library.prevInQueue(currentVideo.id);
    if (prev) open(prev);
  }

  function onUpdate(fn) { hooks.add(fn); return () => hooks.delete(fn); }

  return Object.freeze({
    open,
    close,
    togglePlay,
    seekTo,
    seekBy,
    setSpeed,
    switchQuality,
    selectSubtitle,
    setBounds,
    toggleFullscreen,
    enterPip,
    minimize,
    expand,
    playNext,
    playPrev,
    snapshot,
    onUpdate
  });
})();

if (typeof module !== 'undefined') module.exports = player;
