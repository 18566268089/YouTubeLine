// Dual-platform native RPC bridge: Android (WebMessagePort) + iOS (WKWebView) + Test mock.
const platform = (() => {
  const isIOS = typeof window !== 'undefined' && !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.myut);
  const isAndroid = !isIOS && typeof location !== 'undefined' && location.origin === 'https://myut.invalid';
  const mobile = isAndroid || isIOS;
  const listeners = new Set();

  let port = null;
  let serial = 0;
  const jobs = new Map();

  function handleIncoming(payload) {
    let msg;
    try { msg = typeof payload === 'string' ? JSON.parse(payload) : payload; } catch { return; }
    if (!msg) return;
    if (msg.event) {
      for (const fn of listeners) {
        try { fn(msg.event, msg.data || {}); } catch {}
      }
      return;
    }
    const job = jobs.get(msg.id);
    if (job) job.finish(msg.result);
  }

  if (isAndroid) {
    window.addEventListener('message', e => {
      if (port || (e.source && e.source !== window) || e.data !== 'myut-v1' || !e.ports || !e.ports.length) return;
      port = e.ports[0];
      port.onmessage = ev => handleIncoming(ev.data);
      for (const job of jobs.values()) port.postMessage(job.payload);
    });
  } else if (isIOS) {
    window.__myutReply = payload => handleIncoming(payload);
    window.__myutEvent = (event, data) => handleIncoming({ event, data });
  }

  function rpc(op, args = {}, signal) {
    if (!mobile && typeof window !== 'undefined' && typeof window.__myutMockRpc === 'function') {
      return Promise.resolve(window.__myutMockRpc(op, args));
    }
    if (!mobile) {
      return Promise.reject(new Error('仅支持在 Android / iOS 客户端内运行'));
    }
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const payload = JSON.stringify({ id, op, args });
      const ms = op === 'download' ? 180000 : op === 'playback' ? 45000 : 25000;
      const timer = setTimeout(() => finish(null, new Error('原生服务响应超时')), ms);
      function abort() { finish(null, new DOMException('已取消', 'AbortError')); }
      function finish(value, error) {
        clearTimeout(timer);
        jobs.delete(id);
        if (signal) signal.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value);
      }
      if (signal && signal.aborted) return abort();
      if (signal) signal.addEventListener('abort', abort, { once: true });
      jobs.set(id, { payload, finish });
      if (isAndroid) {
        if (port) port.postMessage(payload);
      } else if (isIOS) {
        window.webkit.messageHandlers.myut.postMessage(payload);
      }
    });
  }

  async function feed(args, signal) {
    let last;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal && signal.aborted) throw new DOMException('已取消', 'AbortError');
      try {
        last = await rpc('feed', args, signal);
      } catch (e) {
        if (e.name === 'AbortError' || attempt > 0) throw e;
        last = { error: 'network' };
      }
      if (!last || !/^(network|timeout|HTTP (408|500|502|503|504))$/i.test(String(last.error || ''))) {
        return last;
      }
      await new Promise(r => setTimeout(r, 350));
    }
    return last;
  }

  function onNativeEvent(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return Object.freeze({
    os: isAndroid ? 'android' : isIOS ? 'ios' : 'web',
    name: isAndroid ? 'Android · WebView' : isIOS ? 'iOS · WKWebView' : 'Preview',
    mobile,
    isAndroid,
    isIOS,
    onNativeEvent,
    feed,
    playback: (args, signal) => rpc('playback', args, signal),
    download: (args, signal) => rpc('download', args, signal),
    read: () => rpc('read', {}),
    save: (revision, body) => rpc('save', { revision, body }),
    cover: (url, signal) => rpc('cover', { url }, signal),
    clearCovers: () => rpc('clearCovers', {}),
    proxyTest: (args) => rpc('proxyTest', args || {}),
    setProxy: (args) => rpc('setProxy', args || {}),
    update: (args) => rpc('update', args || {}),
    minimizeApp: () => rpc('minimizeApp', {}),
    copyText: (text) => rpc('copyText', { text }),
    openExternal: (url) => rpc('openExternal', { url })
  });
})();

if (typeof module !== 'undefined') module.exports = platform;
