// YouTube InnerTube JSON & Atom RSS parser (zero external dependencies).
const ytParser = (() => {
  function textOf(node) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (typeof node.simpleText === 'string') return node.simpleText;
    if (typeof node.content === 'string') return node.content;
    if (Array.isArray(node.runs)) return node.runs.map(r => r && r.text ? r.text : '').join('');
    if (node.accessibility && node.accessibility.accessibilityData && node.accessibility.accessibilityData.label) {
      return node.accessibility.accessibilityData.label;
    }
    return '';
  }

  function bestThumb(thumbs, videoId) {
    const list = Array.isArray(thumbs) ? thumbs : (thumbs && Array.isArray(thumbs.thumbnails) ? thumbs.thumbnails : []);
    if (list.length) {
      const sorted = list.slice().sort((a, b) => ((b.width || 0) - (a.width || 0)));
      const pick = sorted.find(t => t && t.url && (t.width || 0) <= 720) || sorted[0];
      if (pick && pick.url) return pick.url.startsWith('//') ? 'https:' + pick.url : pick.url;
    }
    return videoId ? 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg' : '';
  }

  function parseDurationSeconds(label) {
    if (typeof label === 'number' && Number.isFinite(label)) return Math.max(0, Math.floor(label));
    if (typeof label !== 'string') return 0;
    const m = label.trim().match(/^(\d+:)?(\d{1,2}):(\d{2})$/);
    if (!m) return 0;
    const h = m[1] ? parseInt(m[1], 10) : 0;
    const min = parseInt(m[2], 10);
    const sec = parseInt(m[3], 10);
    return h * 3600 + min * 60 + sec;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = n => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
  }

  function extractVideoRenderer(r) {
    if (!r || typeof r !== 'object') return null;
    const id = r.videoId || (r.navigationEndpoint && r.navigationEndpoint.watchEndpoint && r.navigationEndpoint.watchEndpoint.videoId) || '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    const title = textOf(r.title) || textOf(r.headline) || '';
    if (!title) return null;

    const ownerRun = (r.ownerText && Array.isArray(r.ownerText.runs) && r.ownerText.runs[0])
      || (r.shortBylineText && Array.isArray(r.shortBylineText.runs) && r.shortBylineText.runs[0])
      || (r.longBylineText && Array.isArray(r.longBylineText.runs) && r.longBylineText.runs[0])
      || null;
    const author = (ownerRun && ownerRun.text) || textOf(r.ownerText) || textOf(r.shortBylineText) || '';
    const browseEp = ownerRun && ownerRun.navigationEndpoint && ownerRun.navigationEndpoint.browseEndpoint;
    const channelId = (browseEp && browseEp.browseId) || '';
    const canonical = (browseEp && browseEp.canonicalBaseUrl) || '';
    const handle = canonical.startsWith('/@') ? canonical.slice(1) : '';
    const avatar = bestThumb(
      r.channelThumbnailSupportedRenderers && r.channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer && r.channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer.thumbnail
        || r.channelThumbnail
    );

    const durText = textOf(r.lengthText) || (r.thumbnailOverlays || []).map(o => textOf(o && o.thumbnailOverlayTimeStatusRenderer && o.thumbnailOverlayTimeStatusRenderer.text)).find(Boolean) || '';
    const isLive = /LIVE|直播/i.test(durText) || (Array.isArray(r.badges) && r.badges.some(b => /LIVE|直播/i.test(textOf(b && b.metadataBadgeRenderer && b.metadataBadgeRenderer.label))));
    const views = textOf(r.shortViewCountText) || textOf(r.viewCountText) || '';
    const published = textOf(r.publishedTimeText) || '';

    return {
      id,
      title,
      author,
      channelId,
      handle,
      avatar,
      thumb: bestThumb(r.thumbnail, id),
      duration: isLive ? 'LIVE' : durText,
      durationSec: isLive ? 0 : parseDurationSeconds(durText),
      views,
      published,
      isLive,
      isShort: !!(r.navigationEndpoint && r.navigationEndpoint.reelWatchEndpoint)
    };
  }

  function extractLockupViewModel(vm) {
    if (!vm || typeof vm !== 'object') return null;
    const id = vm.contentId || (vm.rendererContext && vm.rendererContext.commandContext && vm.rendererContext.commandContext.onTap && vm.rendererContext.commandContext.onTap.innertubeCommand && vm.rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint && vm.rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint.videoId) || '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
    const title = textOf(meta && meta.title) || '';
    if (!title) return null;
    const rows = (meta && meta.metadata && meta.metadata.contentMetadataViewModel && meta.metadata.contentMetadataViewModel.metadataRows) || [];
    const parts = [];
    for (const row of rows) {
      for (const p of (row.metadataParts || [])) {
        const t = textOf(p && p.text);
        if (t) parts.push(t);
      }
    }
    const author = parts[0] || '';
    const views = parts[1] || '';
    const published = parts[2] || '';
    const avatarVm = meta && meta.image && meta.image.decoratedAvatarViewModel;
    const browseEp = avatarVm && avatarVm.rendererContext && avatarVm.rendererContext.commandContext && avatarVm.rendererContext.commandContext.onTap && avatarVm.rendererContext.commandContext.onTap.innertubeCommand && avatarVm.rendererContext.commandContext.onTap.innertubeCommand.browseEndpoint;
    const channelId = (browseEp && browseEp.browseId) || '';
    const canonical = (browseEp && browseEp.canonicalBaseUrl) || '';
    const handle = canonical.startsWith('/@') ? canonical.slice(1) : '';
    const avatar = bestThumb(avatarVm && avatarVm.avatar && avatarVm.avatar.avatarViewModel && avatarVm.avatar.avatarViewModel.image && avatarVm.avatar.avatarViewModel.image.sources);

    const thumbVm = vm.contentImage && vm.contentImage.thumbnailViewModel;
    const overlays = (thumbVm && thumbVm.overlays) || [];
    let durText = '';
    for (const ov of overlays) {
      const badges = (ov && ov.thumbnailOverlayBadgeViewModel && ov.thumbnailOverlayBadgeViewModel.thumbnailBadges) || [];
      for (const b of badges) {
        const t = b && b.thumbnailBadgeViewModel && b.thumbnailBadgeViewModel.text;
        if (t) { durText = t; break; }
      }
      if (durText) break;
    }
    const isLive = /LIVE|直播/i.test(durText);
    return {
      id,
      title,
      author,
      channelId,
      handle,
      avatar,
      thumb: bestThumb(thumbVm && thumbVm.image && thumbVm.image.sources, id),
      duration: isLive ? 'LIVE' : durText,
      durationSec: isLive ? 0 : parseDurationSeconds(durText),
      views,
      published,
      isLive,
      isShort: false
    };
  }

  function extractShortsLockup(vm) {
    if (!vm || typeof vm !== 'object') return null;
    const id = (vm.onTap && vm.onTap.innertubeCommand && vm.onTap.innertubeCommand.reelWatchEndpoint && vm.onTap.innertubeCommand.reelWatchEndpoint.videoId) || '';
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    const title = textOf(vm.overlayMetadata && vm.overlayMetadata.primaryText) || '';
    if (!title) return null;
    return {
      id,
      title,
      author: '',
      channelId: '',
      handle: '',
      avatar: '',
      thumb: bestThumb(vm.thumbnail && vm.thumbnail.sources, id),
      duration: 'Shorts',
      durationSec: 0,
      views: textOf(vm.overlayMetadata && vm.overlayMetadata.secondaryText) || '',
      published: '',
      isLive: false,
      isShort: true
    };
  }

  function walkForVideos(root, out, seen, continuations) {
    if (!root || typeof root !== 'object') return;
    if (Array.isArray(root)) {
      for (const item of root) walkForVideos(item, out, seen, continuations);
      return;
    }
    // Skip ads explicitly!
    if (root.adSlotRenderer || root.promotedSparklesWebRenderer || root.promotedVideoRenderer || root.displayAdRenderer || root.inFeedAdLayoutRenderer) {
      return;
    }
    if (root.continuationItemRenderer) {
      const token = root.continuationItemRenderer.continuationEndpoint &&
        root.continuationItemRenderer.continuationEndpoint.continuationCommand &&
        root.continuationItemRenderer.continuationEndpoint.continuationCommand.token;
      if (token && continuations) continuations.push(token);
      return;
    }
    const vr = root.videoRenderer || root.compactVideoRenderer || root.gridVideoRenderer || root.playlistVideoRenderer || root.reelItemRenderer;
    if (vr) {
      const item = extractVideoRenderer(vr);
      if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
      return;
    }
    if (root.lockupViewModel && (!root.lockupViewModel.contentType || root.lockupViewModel.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO')) {
      const item = extractLockupViewModel(root.lockupViewModel);
      if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
      return;
    }
    if (root.shortsLockupViewModel) {
      const item = extractShortsLockup(root.shortsLockupViewModel);
      if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
      return;
    }
    for (const key of Object.keys(root)) {
      if (key === 'topbar' || key === 'responseContext' || key === 'trackingParams' || key === 'frameworkUpdates') continue;
      walkForVideos(root[key], out, seen, continuations);
    }
  }

  function parseFeed(data) {
    const videos = [];
    const seen = new Set();
    const continuations = [];
    walkForVideos(data, videos, seen, continuations);
    return {
      videos,
      continuation: continuations[0] || ''
    };
  }

  function parseChannel(data, fallbackId) {
    const videos = [];
    const seen = new Set();
    const continuations = [];
    walkForVideos(data, videos, seen, continuations);

    const header = data && data.header;
    const c4 = header && header.c4TabbedHeaderRenderer;
    const pageHdr = header && header.pageHeaderRenderer && header.pageHeaderRenderer.content && header.pageHeaderRenderer.content.pageHeaderViewModel;
    const meta = data && data.metadata && data.metadata.channelMetadataRenderer;

    const channelId = (meta && meta.externalId) || (c4 && c4.channelId) || fallbackId || '';
    const name = (meta && meta.title) || textOf(c4 && c4.title) || textOf(pageHdr && pageHdr.title && pageHdr.title.dynamicTextViewModel && pageHdr.title.dynamicTextViewModel.text) || '';
    const description = (meta && meta.description) || '';
    let subscribers = textOf(c4 && c4.subscriberCountText) || '';
    let handle = '';
    if (pageHdr && pageHdr.metadata && pageHdr.metadata.contentMetadataViewModel) {
      const rows = pageHdr.metadata.contentMetadataViewModel.metadataRows || [];
      for (const row of rows) {
        for (const p of (row.metadataParts || [])) {
          const t = textOf(p && p.text);
          if (t.startsWith('@') && !handle) handle = t;
          else if (/订阅|subscriber/i.test(t) && !subscribers) subscribers = t;
        }
      }
    }
    if (!handle && meta && meta.vanityChannelUrl) {
      const m = meta.vanityChannelUrl.match(/\/(@[A-Za-z0-9._-]+)/);
      if (m) handle = m[1];
    }
    const avatar = bestThumb(
      (meta && meta.avatar) || (c4 && c4.avatar) ||
      (pageHdr && pageHdr.image && pageHdr.image.decoratedAvatarViewModel && pageHdr.image.decoratedAvatarViewModel.avatar && pageHdr.image.decoratedAvatarViewModel.avatar.avatarViewModel && pageHdr.image.decoratedAvatarViewModel.avatar.avatarViewModel.image && pageHdr.image.decoratedAvatarViewModel.avatar.avatarViewModel.image.sources)
    );

    // Fill missing author/channelId on channel videos
    for (const v of videos) {
      if (!v.author && name) v.author = name;
      if (!v.channelId && channelId) v.channelId = channelId;
      if (!v.handle && handle) v.handle = handle;
      if (!v.avatar && avatar) v.avatar = avatar;
    }

    return {
      channel: { channelId, name, handle, avatar, subscribers, description },
      videos,
      continuation: continuations[0] || ''
    };
  }

  function parseChaptersFromDescription(desc) {
    if (typeof desc !== 'string' || !desc) return [];
    const lines = desc.split(/\r?\n/);
    const chapters = [];
    for (const raw of lines) {
      const line = raw.trim();
      const m = line.match(/^(?:\[)?((?:\d+:)?\d{1,2}:\d{2})(?:\])?\s*[-–—:|]?\s+(.{1,120})$/);
      if (!m) continue;
      const startSec = parseDurationSeconds(m[1]);
      if (chapters.length === 0 && startSec > 10) continue;
      if (chapters.length > 0 && startSec <= chapters[chapters.length - 1].startSec) continue;
      chapters.push({ startSec, time: m[1], title: m[2].trim() });
    }
    return chapters.length >= 2 ? chapters : [];
  }

  function parseVideoDetail(nextData, playerData, videoId) {
    const vd = (playerData && playerData.videoDetails) || {};
    const micro = (playerData && playerData.microformat && playerData.microformat.playerMicroformatRenderer) || {};
    let title = vd.title || '';
    let author = vd.author || '';
    let channelId = vd.channelId || '';
    let description = vd.shortDescription || textOf(micro.description) || '';
    let views = vd.viewCount ? Number(vd.viewCount).toLocaleString() + ' 次观看' : '';
    let published = micro.publishDate || '';
    let avatar = '';
    let subscribers = '';
    let likes = '';
    let commentsContinuation = '';

    const contents = nextData && nextData.contents && nextData.contents.twoColumnWatchNextResults;
    const primaryList = (contents && contents.results && contents.results.results && contents.results.results.contents) || [];
    for (const item of primaryList) {
      if (item.videoPrimaryInfoRenderer) {
        const p = item.videoPrimaryInfoRenderer;
        if (!title) title = textOf(p.title);
        const vText = textOf(p.viewCount && p.viewCount.videoViewCountRenderer && (p.viewCount.videoViewCountRenderer.shortViewCount || p.viewCount.videoViewCountRenderer.viewCount));
        if (vText) views = vText;
        const dText = textOf(p.relativeDateText) || textOf(p.dateText);
        if (dText) published = dText;
        const actions = (p.videoActions && p.videoActions.menuRenderer && p.videoActions.menuRenderer.topLevelButtons) || [];
        for (const btn of actions) {
          const vm = btn && btn.segmentedLikeDislikeButtonViewModel && btn.segmentedLikeDislikeButtonViewModel.likeButtonViewModel && btn.segmentedLikeDislikeButtonViewModel.likeButtonViewModel.likeButtonViewModel;
          const lText = vm && vm.toggleButtonViewModel && vm.toggleButtonViewModel.toggleButtonViewModel && vm.toggleButtonViewModel.toggleButtonViewModel.defaultButtonViewModel && vm.toggleButtonViewModel.toggleButtonViewModel.defaultButtonViewModel.buttonViewModel && vm.toggleButtonViewModel.toggleButtonViewModel.defaultButtonViewModel.buttonViewModel.title;
          if (lText) likes = lText;
        }
      }
      if (item.videoSecondaryInfoRenderer) {
        const s = item.videoSecondaryInfoRenderer;
        const owner = s.owner && s.owner.videoOwnerRenderer;
        if (owner) {
          if (!author) author = textOf(owner.title);
          if (!channelId) channelId = (owner.navigationEndpoint && owner.navigationEndpoint.browseEndpoint && owner.navigationEndpoint.browseEndpoint.browseId) || '';
          avatar = bestThumb(owner.thumbnail);
          subscribers = textOf(owner.subscriberCountText);
        }
        const desc = textOf(s.attributedDescription) || textOf(s.description);
        if (desc && desc.length > description.length) description = desc;
      }
      if (item.itemSectionRenderer) {
        for (const sub of (item.itemSectionRenderer.contents || [])) {
          const tok = sub && sub.continuationItemRenderer && sub.continuationItemRenderer.continuationEndpoint && sub.continuationItemRenderer.continuationEndpoint.continuationCommand && sub.continuationItemRenderer.continuationEndpoint.continuationCommand.token;
          if (tok && !commentsContinuation) commentsContinuation = tok;
        }
      }
    }

    // Fallback scan for comments continuation token in engagementPanels
    if (!commentsContinuation && nextData && Array.isArray(nextData.engagementPanels)) {
      for (const panel of nextData.engagementPanels) {
        const p = panel && panel.engagementPanelSectionListRenderer;
        if (!p) continue;
        const id = p.panelIdentifier || '';
        if (!id.includes('comment')) continue;
        const found = [];
        walkForVideos(p, [], new Set(), found);
        if (found[0]) { commentsContinuation = found[0]; break; }
      }
    }

    const related = [];
    const seen = new Set([videoId]);
    const secondary = contents && contents.secondaryResults && contents.secondaryResults.secondaryResults;
    if (secondary) walkForVideos(secondary, related, seen, null);

    const captionTracks = (playerData && playerData.captions && playerData.captions.playerCaptionsTracklistRenderer && playerData.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
    const subtitles = captionTracks.map(t => ({
      lang: t.languageCode || '',
      name: textOf(t.name) || t.languageCode || '',
      baseUrl: t.baseUrl || '',
      isAuto: t.kind === 'asr',
      isTranslatable: !!t.isTranslatable
    })).filter(t => t.baseUrl);

    const durationSec = Number(vd.lengthSeconds) || 0;
    return {
      video: {
        id: videoId || vd.videoId || '',
        title,
        author,
        channelId,
        avatar,
        subscribers,
        views,
        likes,
        published,
        description,
        durationSec,
        duration: vd.isLiveContent ? 'LIVE' : formatDuration(durationSec),
        isLive: !!vd.isLiveContent,
        thumb: bestThumb(vd.thumbnail, videoId)
      },
      chapters: parseChaptersFromDescription(description),
      subtitles,
      related,
      commentsContinuation
    };
  }

  function parseComments(data) {
    const comments = [];
    let continuation = '';
    const entityMap = new Map();

    // New YouTube frameworkUpdates commentEntityPayload format
    const mutations = data && data.frameworkUpdates && data.frameworkUpdates.entityBatchUpdate && data.frameworkUpdates.entityBatchUpdate.mutations;
    if (Array.isArray(mutations)) {
      for (const m of mutations) {
        const c = m && m.payload && m.payload.commentEntityPayload;
        if (c && c.properties && c.properties.commentId) {
          entityMap.set(c.properties.commentId, {
            id: c.properties.commentId,
            text: (c.properties.content && c.properties.content.content) || '',
            published: c.properties.publishedTime || '',
            author: (c.author && c.author.displayName) || '',
            avatar: (c.author && c.author.avatarThumbnailUrl) || '',
            channelId: (c.author && c.author.channelId) || '',
            likes: (c.toolbar && c.toolbar.likeCountNotliked) || (c.toolbar && c.toolbar.likeCountLiked) || '',
            replyCount: (c.toolbar && c.toolbar.replyCount) || ''
          });
        }
      }
    }

    const endpoints = data && Array.isArray(data.onResponseReceivedEndpoints) ? data.onResponseReceivedEndpoints : [];
    for (const ep of endpoints) {
      const items = (ep.reloadContinuationItemsCommand && ep.reloadContinuationItemsCommand.continuationItems)
        || (ep.appendContinuationItemsAction && ep.appendContinuationItemsAction.continuationItems)
        || [];
      for (const item of items) {
        if (item.continuationItemRenderer) {
          const tok = (item.continuationItemRenderer.continuationEndpoint && item.continuationItemRenderer.continuationEndpoint.continuationCommand && item.continuationItemRenderer.continuationEndpoint.continuationCommand.token)
            || (item.continuationItemRenderer.button && item.continuationItemRenderer.button.buttonRenderer && item.continuationItemRenderer.button.buttonRenderer.command && item.continuationItemRenderer.button.buttonRenderer.command.continuationCommand && item.continuationItemRenderer.button.buttonRenderer.command.continuationCommand.token)
            || '';
          if (tok && !continuation) continuation = tok;
          continue;
        }
        if (item.commentThreadRenderer) {
          const tr = item.commentThreadRenderer;
          let entry = null;
          if (tr.commentViewModel && tr.commentViewModel.commentViewModel) {
            const cid = tr.commentViewModel.commentViewModel.commentId;
            if (cid && entityMap.has(cid)) entry = Object.assign({}, entityMap.get(cid));
          } else if (tr.comment && tr.comment.commentRenderer) {
            const cr = tr.comment.commentRenderer;
            entry = {
              id: cr.commentId || '',
              text: textOf(cr.contentText),
              published: textOf(cr.publishedTimeText),
              author: textOf(cr.authorText),
              avatar: bestThumb(cr.authorThumbnail),
              channelId: (cr.authorEndpoint && cr.authorEndpoint.browseEndpoint && cr.authorEndpoint.browseEndpoint.browseId) || '',
              likes: textOf(cr.voteCount) || '',
              replyCount: cr.replyCount ? String(cr.replyCount) : ''
            };
          }
          if (entry && entry.text) {
            let replyToken = '';
            const rep = tr.replies && tr.replies.commentRepliesRenderer;
            if (rep && Array.isArray(rep.contents)) {
              for (const rc of rep.contents) {
                const t = rc && rc.continuationItemRenderer && rc.continuationItemRenderer.continuationEndpoint && rc.continuationItemRenderer.continuationEndpoint.continuationCommand && rc.continuationItemRenderer.continuationEndpoint.continuationCommand.token;
                if (t) { replyToken = t; break; }
              }
            }
            entry.replyContinuation = replyToken;
            comments.push(entry);
          }
        } else if (item.commentViewModel && item.commentViewModel.commentViewModel) {
          const cid = item.commentViewModel.commentViewModel.commentId;
          if (cid && entityMap.has(cid)) comments.push(Object.assign({ replyContinuation: '' }, entityMap.get(cid)));
        } else if (item.commentRenderer) {
          const cr = item.commentRenderer;
          comments.push({
            id: cr.commentId || '',
            text: textOf(cr.contentText),
            published: textOf(cr.publishedTimeText),
            author: textOf(cr.authorText),
            avatar: bestThumb(cr.authorThumbnail),
            channelId: (cr.authorEndpoint && cr.authorEndpoint.browseEndpoint && cr.authorEndpoint.browseEndpoint.browseId) || '',
            likes: textOf(cr.voteCount) || '',
            replyCount: '',
            replyContinuation: ''
          });
        }
      }
    }

    // If entityMap had entries not linked by threadRenderer (edge case), preserve them
    if (!comments.length && entityMap.size) {
      for (const v of entityMap.values()) {
        if (v.text) comments.push(Object.assign({ replyContinuation: '' }, v));
      }
    }
    return { comments, continuation };
  }

  function decodeXml(str) {
    return String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'");
  }

  function parseRss(xml) {
    if (typeof xml !== 'string' || !xml.includes('<entry>')) return [];
    const out = [];
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
    for (const block of entries) {
      const pick = re => { const m = block.match(re); return m ? decodeXml(m[1].trim()) : ''; };
      const id = pick(/<yt:videoId>([^<]+)<\/yt:videoId>/);
      if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
      const channelId = pick(/<yt:channelId>([^<]+)<\/yt:channelId>/);
      const title = pick(/<title>([^<]*)<\/title>/);
      const author = pick(/<author>[\s\S]*?<name>([^<]*)<\/name>/);
      const publishedRaw = pick(/<published>([^<]+)<\/published>/);
      const viewsMatch = block.match(/<media:statistics[^>]*views="(\d+)"/);
      const publishedMs = Date.parse(publishedRaw) || 0;
      out.push({
        id,
        title,
        author,
        channelId,
        handle: '',
        avatar: '',
        thumb: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
        duration: '',
        durationSec: 0,
        views: viewsMatch ? Number(viewsMatch[1]).toLocaleString() + ' 次观看' : '',
        published: publishedRaw ? publishedRaw.slice(0, 10) : '',
        publishedMs,
        isLive: false,
        isShort: false
      });
    }
    return out;
  }

  function parseSuggestions(raw) {
    if (Array.isArray(raw) && Array.isArray(raw[1])) {
      return raw[1].map(item => Array.isArray(item) ? String(item[0] || '') : String(item || '')).filter(Boolean).slice(0, 10);
    }
    return [];
  }

  return Object.freeze({
    textOf,
    parseDurationSeconds,
    formatDuration,
    parseFeed,
    parseChannel,
    parseVideoDetail,
    parseChaptersFromDescription,
    parseComments,
    parseRss,
    parseSuggestions
  });
})();

if (typeof module !== 'undefined') module.exports = ytParser;
