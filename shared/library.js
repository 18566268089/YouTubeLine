// Encrypted personal data store: subscriptions, favorites folders, watch history, queue, prefs.
const library = (() => {
  const DEFAULT_PREFS = {
    theme: 'dark',          // 'dark' | 'oled' | 'light'
    defaultQuality: '1080', // 'best' | '2160' | '1440' | '1080' | '720' | '480' | '360'
    defaultSpeed: 1,
    subtitleEnabled: true,
    bilingualEnabled: true,
    subtitleLang: 'zh-Hans',
    subtitleSize: 16,
    bgPlay: true,
    autoPip: true,
    recordHistory: true,
    saveSearch: true,
    proxyMode: 'system',    // 'system' | 'manual' | 'direct'
    proxyType: 'http',      // 'http' | 'socks5'
    proxyHost: '127.0.0.1',
    proxyPort: 7890,
    autoCheckUpdate: true,
    updatePrerelease: false,
    updateProxy: '',
    ignoredUpdateVersion: '',
    lastUpdateCheck: 0
  };

  function defaultState() {
    return {
      version: 1,
      subscriptions: [],
      folders: [
        { id: 'watch_later', name: '稍后再看', items: [] },
        { id: 'default', name: '默认收藏', items: [] }
      ],
      history: [],
      queue: [],
      searches: [],
      prefs: Object.assign({}, DEFAULT_PREFS)
    };
  }

  let state = defaultState();
  let revision = '0';
  let saveTimer = null;
  let saving = false;
  let dirty = false;
  const listeners = new Set();

  function normalizeVideo(v) {
    if (!v || !v.id) return null;
    return {
      id: String(v.id),
      title: String(v.title || '未命名视频').slice(0, 200),
      author: String(v.author || '').slice(0, 100),
      channelId: String(v.channelId || '').slice(0, 64),
      handle: String(v.handle || '').slice(0, 80),
      avatar: String(v.avatar || ''),
      thumb: String(v.thumb || ('https://i.ytimg.com/vi/' + v.id + '/hqdefault.jpg')),
      duration: String(v.duration || ''),
      durationSec: Math.max(0, Math.floor(Number(v.durationSec) || 0)),
      views: String(v.views || ''),
      published: String(v.published || ''),
      isLive: !!v.isLive
    };
  }

  function hydrate(raw) {
    const base = defaultState();
    if (!raw || typeof raw !== 'object') return base;
    if (Array.isArray(raw.subscriptions)) {
      const seen = new Set();
      base.subscriptions = raw.subscriptions
        .filter(s => s && s.channelId && !seen.has(s.channelId) && seen.add(s.channelId))
        .map(s => ({
          channelId: String(s.channelId),
          name: String(s.name || s.handle || s.channelId),
          handle: String(s.handle || ''),
          avatar: String(s.avatar || ''),
          addedAt: Number(s.addedAt) || Date.now()
        }));
    }
    if (Array.isArray(raw.folders) && raw.folders.length) {
      base.folders = raw.folders
        .filter(f => f && f.id && f.name)
        .map(f => ({
          id: String(f.id),
          name: String(f.name).slice(0, 40),
          items: Array.isArray(f.items) ? f.items.map(normalizeVideo).filter(Boolean) : []
        }));
      if (!base.folders.some(f => f.id === 'watch_later')) {
        base.folders.unshift({ id: 'watch_later', name: '稍后再看', items: [] });
      }
    }
    if (Array.isArray(raw.history)) {
      base.history = raw.history.slice(0, 300).map(h => {
        const v = normalizeVideo(h);
        if (!v) return null;
        return Object.assign(v, {
          progressSec: Math.max(0, Math.floor(Number(h.progressSec) || 0)),
          watchedAt: Number(h.watchedAt) || Date.now()
        });
      }).filter(Boolean);
    }
    if (Array.isArray(raw.queue)) {
      const seen = new Set();
      base.queue = raw.queue.map(normalizeVideo).filter(v => v && !seen.has(v.id) && seen.add(v.id));
    }
    if (Array.isArray(raw.searches)) {
      base.searches = raw.searches.filter(s => typeof s === 'string' && s.trim()).slice(0, 30);
    }
    if (raw.prefs && typeof raw.prefs === 'object') {
      base.prefs = Object.assign({}, DEFAULT_PREFS, raw.prefs);
    }
    return base;
  }

  function emit(kind) {
    for (const fn of listeners) {
      try { fn(kind, state); } catch {}
    }
  }

  async function flushSave() {
    if (saving || !dirty) return;
    saving = true;
    dirty = false;
    try {
      const body = JSON.stringify(state);
      const res = await platform.save(revision, body);
      if (res && res.revision) revision = String(res.revision);
      else if (res && res.conflict && res.data) {
        revision = String(res.revision || revision);
      }
    } catch {
      dirty = true;
    } finally {
      saving = false;
      if (dirty) scheduleSave(800);
    }
  }

  function scheduleSave(delay = 250) {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, delay);
  }

  async function load() {
    try {
      const res = await platform.read();
      if (res && typeof res === 'object') {
        revision = String(res.revision || '0');
        state = hydrate(res.data || {});
      }
    } catch {
      state = defaultState();
    }
    emit('load');
    return state;
  }

  // Subscriptions
  function isSubscribed(channelId) {
    return !!channelId && state.subscriptions.some(s => s.channelId === channelId);
  }

  function toggleSubscription(ch) {
    if (!ch || !ch.channelId) return false;
    const idx = state.subscriptions.findIndex(s => s.channelId === ch.channelId);
    let subscribed;
    if (idx >= 0) {
      state.subscriptions.splice(idx, 1);
      subscribed = false;
    } else {
      state.subscriptions.unshift({
        channelId: ch.channelId,
        name: ch.name || ch.author || ch.handle || ch.channelId,
        handle: ch.handle || '',
        avatar: ch.avatar || '',
        addedAt: Date.now()
      });
      subscribed = true;
    }
    scheduleSave();
    emit('subscriptions');
    return subscribed;
  }

  // Favorites Folders
  function isFavorited(videoId) {
    return !!videoId && state.folders.some(f => f.items.some(i => i.id === videoId));
  }

  function foldersContaining(videoId) {
    return state.folders.filter(f => f.items.some(i => i.id === videoId)).map(f => f.id);
  }

  function toggleFavorite(folderId, video) {
    const folder = state.folders.find(f => f.id === folderId);
    const v = normalizeVideo(video);
    if (!folder || !v) return false;
    const idx = folder.items.findIndex(i => i.id === v.id);
    let added;
    if (idx >= 0) {
      folder.items.splice(idx, 1);
      added = false;
    } else {
      folder.items.unshift(v);
      added = true;
    }
    scheduleSave();
    emit('folders');
    return added;
  }

  function createFolder(name) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return null;
    const id = 'f_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const folder = { id, name: clean, items: [] };
    state.folders.push(folder);
    scheduleSave();
    emit('folders');
    return folder;
  }

  function renameFolder(folderId, name) {
    const clean = String(name || '').trim().slice(0, 40);
    const folder = state.folders.find(f => f.id === folderId);
    if (!folder || !clean || folder.id === 'watch_later') return false;
    folder.name = clean;
    scheduleSave();
    emit('folders');
    return true;
  }

  function deleteFolder(folderId) {
    if (folderId === 'watch_later' || folderId === 'default') return false;
    const idx = state.folders.findIndex(f => f.id === folderId);
    if (idx < 0) return false;
    state.folders.splice(idx, 1);
    scheduleSave();
    emit('folders');
    return true;
  }

  // Watch History & Resume Progress
  function recordWatch(video, progressSec, durationSec = 0) {
    if (!state.prefs.recordHistory) return;
    const v = normalizeVideo(video);
    if (!v) return;
    if (durationSec > 0) v.durationSec = Math.floor(durationSec);
    const existingIdx = state.history.findIndex(h => h.id === v.id);
    const prevProgress = existingIdx >= 0 ? state.history[existingIdx].progressSec : 0;
    const rawProgress = (typeof progressSec === 'number' && Number.isFinite(progressSec)) ? progressSec : prevProgress;
    const nextProgress = Math.max(0, Math.floor(rawProgress || 0));
    const entry = Object.assign(v, {
      progressSec: v.durationSec > 0 && nextProgress >= v.durationSec - 8 ? 0 : nextProgress,
      watchedAt: Date.now()
    });
    if (existingIdx >= 0) state.history.splice(existingIdx, 1);
    state.history.unshift(entry);
    if (state.history.length > 300) state.history.length = 300;
    scheduleSave(600);
    emit('history');
  }

  function getResumeSec(videoId) {
    const item = state.history.find(h => h.id === videoId);
    if (!item || item.progressSec < 5) return 0;
    if (item.durationSec > 0 && item.progressSec >= item.durationSec - 10) return 0;
    return item.progressSec;
  }

  function removeHistory(videoId) {
    state.history = state.history.filter(h => h.id !== videoId);
    scheduleSave();
    emit('history');
  }

  function clearHistory() {
    state.history = [];
    scheduleSave();
    emit('history');
  }

  // Play Queue
  function inQueue(videoId) {
    return state.queue.some(q => q.id === videoId);
  }

  function addToQueue(video, playNext = false) {
    const v = normalizeVideo(video);
    if (!v) return false;
    state.queue = state.queue.filter(q => q.id !== v.id);
    if (playNext) state.queue.unshift(v);
    else state.queue.push(v);
    scheduleSave();
    emit('queue');
    return true;
  }

  function removeFromQueue(videoId) {
    state.queue = state.queue.filter(q => q.id !== videoId);
    scheduleSave();
    emit('queue');
  }

  function clearQueue() {
    state.queue = [];
    scheduleSave();
    emit('queue');
  }

  function nextInQueue(currentId) {
    if (!state.queue.length) return null;
    const idx = state.queue.findIndex(q => q.id === currentId);
    if (idx >= 0 && idx + 1 < state.queue.length) return state.queue[idx + 1];
    if (idx < 0) return state.queue[0];
    return null;
  }

  function prevInQueue(currentId) {
    if (!state.queue.length) return null;
    const idx = state.queue.findIndex(q => q.id === currentId);
    if (idx > 0) return state.queue[idx - 1];
    return null;
  }

  // Search History
  function addSearch(q) {
    if (!state.prefs.saveSearch) return;
    const text = String(q || '').trim();
    if (!text) return;
    state.searches = [text, ...state.searches.filter(s => s !== text)].slice(0, 30);
    scheduleSave();
    emit('searches');
  }

  function clearSearches() {
    state.searches = [];
    scheduleSave();
    emit('searches');
  }

  // Prefs
  function updatePrefs(patch) {
    state.prefs = Object.assign({}, state.prefs, patch || {});
    scheduleSave();
    emit('prefs');
    return state.prefs;
  }

  function getState() { return state; }
  function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  return Object.freeze({
    DEFAULT_PREFS,
    load,
    flushSave,
    getState,
    subscribe,
    isSubscribed,
    toggleSubscription,
    isFavorited,
    foldersContaining,
    toggleFavorite,
    createFolder,
    renameFolder,
    deleteFolder,
    recordWatch,
    getResumeSec,
    removeHistory,
    clearHistory,
    inQueue,
    addToQueue,
    removeFromQueue,
    clearQueue,
    nextInQueue,
    prevInQueue,
    addSearch,
    clearSearches,
    updatePrefs
  });
})();

if (typeof module !== 'undefined') module.exports = library;
