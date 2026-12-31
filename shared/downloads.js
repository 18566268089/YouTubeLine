// Offline video & audio download queue manager.
const downloadsUI = (() => {
  let state = {
    engineReady: true,
    active: null,
    waiting: [],
    failed: [],
    completed: [],
    folder: ''
  };
  let pollTimer = null;
  const hooks = new Set();

  function emit() {
    for (const fn of hooks) {
      try { fn(state); } catch {}
    }
  }

  async function refresh() {
    try {
      const res = await platform.download({ op: 'status' });
      if (res && !res.error) {
        state = Object.assign({}, state, res);
        emit();
        if (state.active || (state.waiting && state.waiting.length)) startPolling();
        else stopPolling();
      }
    } catch {}
    return state;
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(refresh, 1500);
  }

  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  async function probe(videoId) {
    return platform.download({ op: 'probe', videoId });
  }

  async function enqueue(video, quality = '1080', mode = 'video') {
    if (!video || !video.id) return { error: '无效视频' };
    const res = await platform.download({
      op: 'start',
      videoId: video.id,
      title: video.title || video.id,
      author: video.author || '',
      thumb: video.thumb || '',
      quality: String(quality || '1080'),
      mode: mode === 'audio' ? 'audio' : 'video'
    });
    await refresh();
    return res;
  }

  async function cancel(taskId) {
    await platform.download({ op: 'cancel', taskId: taskId || '' });
    return refresh();
  }

  async function retry(taskId) {
    await platform.download({ op: 'retry', taskId: taskId || '' });
    return refresh();
  }

  async function removeFile(file) {
    await platform.download({ op: 'delete', file });
    return refresh();
  }

  function getState() { return state; }
  function onUpdate(fn) { hooks.add(fn); return () => hooks.delete(fn); }

  return Object.freeze({
    refresh,
    probe,
    enqueue,
    cancel,
    retry,
    removeFile,
    getState,
    onUpdate
  });
})();

if (typeof module !== 'undefined') module.exports = downloadsUI;
