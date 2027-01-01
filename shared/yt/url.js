// YouTube URL, video ID, channel handle/ID, and playlist normalizer.
const ytUrl = (() => {
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{20,30}$/;
  const HANDLE_RE = /^@[A-Za-z0-9._-]{2,60}$/;
  const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{10,80}$/;
  const YT_HOSTS = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com',
    'music.youtube.com', 'youtu.be', 'www.youtu.be',
    'youtube-nocookie.com', 'www.youtube-nocookie.com'
  ]);

  function isValidVideoId(id) {
    return typeof id === 'string' && VIDEO_ID_RE.test(id);
  }

  function isValidChannelId(id) {
    return typeof id === 'string' && CHANNEL_ID_RE.test(id);
  }

  function isValidHandle(h) {
    return typeof h === 'string' && HANDLE_RE.test(h);
  }

  function parseInput(raw) {
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    if (!text) return null;
    if (isValidVideoId(text) && !/^[a-z]{11}$/.test(text) && !/^[A-Z]{11}$/.test(text)) {
      return { kind: 'video', videoId: text };
    }
    if (isValidChannelId(text)) return { kind: 'channel', channelId: text };
    if (isValidHandle(text)) return { kind: 'channel', handle: text };

    let normalized = text;
    if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(normalized)) {
      normalized = 'https://' + normalized;
    }
    let u;
    try {
      u = new URL(normalized);
    } catch {
      return null;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (!YT_HOSTS.has(host)) return null;

    const segs = u.pathname.split('/').filter(Boolean);
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      const id = segs[0] || '';
      if (isValidVideoId(id)) {
        return { kind: 'video', videoId: id, list: u.searchParams.get('list') || '' };
      }
      return null;
    }

    const vParam = u.searchParams.get('v') || '';
    if ((segs[0] === 'watch' || segs.length === 0) && isValidVideoId(vParam)) {
      return { kind: 'video', videoId: vParam, list: u.searchParams.get('list') || '' };
    }
    if ((segs[0] === 'shorts' || segs[0] === 'embed' || segs[0] === 'live' || segs[0] === 'v') && isValidVideoId(segs[1])) {
      return { kind: 'video', videoId: segs[1] };
    }
    if (segs[0] === 'playlist') {
      const list = u.searchParams.get('list') || '';
      if (PLAYLIST_ID_RE.test(list)) return { kind: 'playlist', playlistId: list };
    }
    if (segs[0] === 'channel' && isValidChannelId(segs[1])) {
      return { kind: 'channel', channelId: segs[1] };
    }
    if (segs[0] && segs[0].startsWith('@') && isValidHandle(decodeURIComponent(segs[0]))) {
      return { kind: 'channel', handle: decodeURIComponent(segs[0]) };
    }
    if ((segs[0] === 'c' || segs[0] === 'user') && segs[1]) {
      return { kind: 'channel', vanity: '/' + segs[0] + '/' + segs[1] };
    }
    return null;
  }

  function watchUrl(videoId) {
    return isValidVideoId(videoId) ? 'https://www.youtube.com/watch?v=' + videoId : '';
  }

  function embedUrl(videoId) {
    return isValidVideoId(videoId) ? 'https://www.youtube-nocookie.com/embed/' + videoId + '?autoplay=1&rel=0&playsinline=1&origin=https%3A%2F%2Fmyut.invalid' : '';
  }

  function thumbUrl(videoId, quality = 'hqdefault') {
    if (!isValidVideoId(videoId)) return '';
    return 'https://i.ytimg.com/vi/' + videoId + '/' + quality + '.jpg';
  }

  function channelUrl(channelId, handle) {
    if (isValidChannelId(channelId)) return 'https://www.youtube.com/channel/' + channelId;
    if (isValidHandle(handle)) return 'https://www.youtube.com/' + handle;
    return '';
  }

  return Object.freeze({
    isValidVideoId,
    isValidChannelId,
    isValidHandle,
    parseInput,
    watchUrl,
    embedUrl,
    thumbUrl,
    channelUrl
  });
})();

if (typeof module !== 'undefined') module.exports = ytUrl;
