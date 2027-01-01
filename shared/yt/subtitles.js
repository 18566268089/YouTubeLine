// YouTube subtitle parser (json3 / WebVTT / timedtext XML) & bilingual merger.
const ytSubtitles = (() => {
  function decodeEntities(s) {
    return String(s || '')
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseJson3(data) {
    const obj = typeof data === 'string' ? JSON.parse(data) : data;
    const events = (obj && Array.isArray(obj.events)) ? obj.events : [];
    const cues = [];
    for (const ev of events) {
      if (!Array.isArray(ev.segs)) continue;
      const text = ev.segs.map(s => (s && s.utf8) || '').join('').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const start = (Number(ev.tStartMs) || 0) / 1000;
      const dur = (Number(ev.dDurationMs) || 2500) / 1000;
      cues.push({ start, end: start + Math.max(0.3, dur), text });
    }
    return normalizeCues(cues);
  }

  function parseXml(xml) {
    if (typeof xml !== 'string') return [];
    const cues = [];
    const re = /<(?:text|p)\b([^>]*)>([\s\S]*?)<\/(?:text|p)>/g;
    let m;
    while ((m = re.exec(xml))) {
      const attrs = m[1];
      const text = decodeEntities(m[2]);
      if (!text) continue;
      const startAttr = attrs.match(/\b(?:start|t)="([\d.]+)"/);
      const durAttr = attrs.match(/\b(?:dur|d)="([\d.]+)"/);
      if (!startAttr) continue;
      const isMs = /\bt="/.test(attrs);
      const start = parseFloat(startAttr[1]) / (isMs ? 1000 : 1);
      const dur = durAttr ? parseFloat(durAttr[1]) / (isMs ? 1000 : 1) : 2.5;
      cues.push({ start, end: start + Math.max(0.3, dur), text });
    }
    return normalizeCues(cues);
  }

  function parseTimestamp(str) {
    const m = String(str || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
    if (!m) return NaN;
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
    return h * 3600 + min * 60 + sec + ms / 1000;
  }

  function parseVtt(vtt) {
    if (typeof vtt !== 'string') return [];
    const blocks = vtt.replace(/\r\n/g, '\n').split(/\n{2,}/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
      const timeIdx = lines.findIndex(l => l.includes('-->'));
      if (timeIdx < 0) continue;
      const parts = lines[timeIdx].split('-->');
      const start = parseTimestamp(parts[0].trim());
      const end = parseTimestamp(parts[1].trim().split(/\s+/)[0]);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      const text = decodeEntities(lines.slice(timeIdx + 1).join(' '));
      if (!text) continue;
      cues.push({ start, end: Math.max(start + 0.3, end), text });
    }
    return normalizeCues(cues);
  }

  function normalizeCues(cues) {
    cues.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const c of cues) {
      const prev = merged[merged.length - 1];
      if (prev && prev.text === c.text && c.start <= prev.end + 0.15) {
        prev.end = Math.max(prev.end, c.end);
      } else {
        merged.push({ start: c.start, end: c.end, text: c.text });
      }
    }
    return merged;
  }

  function parseAuto(raw) {
    if (!raw) return [];
    if (typeof raw === 'object') return parseJson3(raw);
    const text = String(raw).trim();
    if (!text) return [];
    if (text.startsWith('{')) {
      try { return parseJson3(text); } catch { return []; }
    }
    if (text.startsWith('WEBVTT') || text.includes('-->')) return parseVtt(text);
    if (text.startsWith('<')) return parseXml(text);
    return [];
  }

  function findCue(cues, timeSec) {
    if (!Array.isArray(cues) || !cues.length) return null;
    // Binary search for the rightmost cue with c.start <= timeSec
    let lo = 0, hi = cues.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= timeSec) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (idx < 0) return null;
    // Scan backward briefly to handle overlapping ASR cues where an earlier cue extends past a shorter later cue
    const limit = Math.max(0, idx - 8);
    for (let i = idx; i >= limit; i--) {
      const c = cues[i];
      if (timeSec >= c.start && timeSec <= c.end) return c;
      if (timeSec - c.start > 20) break;
    }
    return null;
  }

  function activeAt(primaryCues, secondaryCues, timeSec) {
    const p = findCue(primaryCues, timeSec);
    const s = secondaryCues && secondaryCues.length ? findCue(secondaryCues, timeSec) : null;
    if (!p && !s) return null;
    const primary = p ? p.text : '';
    const secondary = s && s.text !== primary ? s.text : '';
    return { primary, secondary };
  }

  function pickDefaultTrack(tracks, preferredLang = 'zh') {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    const manual = tracks.filter(t => !t.isAuto);
    const pool = manual.length ? manual : tracks;
    const pref = preferredLang.toLowerCase();
    return pool.find(t => t.lang.toLowerCase().startsWith(pref))
      || pool.find(t => t.lang.toLowerCase().startsWith('en'))
      || pool[0];
  }

  return Object.freeze({
    parseJson3,
    parseXml,
    parseVtt,
    parseAuto,
    findCue,
    activeAt,
    pickDefaultTrack
  });
})();

if (typeof module !== 'undefined') module.exports = ytSubtitles;
