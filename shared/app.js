// MyUT main mobile SPA controller.
(() => {
  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);

  let activeTab = 'home';
  let activeMeTab = 'favorites';
  let activeFolderId = 'watch_later';
  let activeCategory = 'home';
  let feedMode = 'home'; // 'home' | 'search' | 'channel'
  let feedQuery = '';
  let feedChannel = null;
  let feedVideos = [];
  let feedContinuation = '';
  let feedLoading = false;
  let feedSeq = 0;
  let activeSubFilter = ''; // '' = all subscriptions RSS, or channelId
  let hudVisible = true;
  let hudTimer = null;
  let seekingDrag = false;
  let toastTimer = null;
  let suggestTimer = null;
  let lastTapTime = 0;
  let lastTapSide = '';
  let singleTapTimer = null;
  let longPressTimer = null;
  let wasLongPress = false;
  let speedBeforeHold = 1;
  let inputCallback = null;

  function toast(msg) {
    const el = $('toast');
    el.textContent = String(msg || '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }

  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function applyTheme() {
    const prefs = library.getState().prefs;
    document.body.dataset.theme = prefs.theme || 'dark';
  }

  function syncViewportBounds() {
    const sheet = $('playerSheet');
    const vp = $('nativeViewport');
    const st = player.snapshot();
    const showNative = !sheet.hidden && !st.minimized && !st.usingEmbed && !st.audioOnly && !!st.video;
    document.documentElement.classList.toggle('native-video', showNative);
    document.body.classList.toggle('native-video', showNative);
    if (!showNative) {
      player.setBounds(null, false);
      return;
    }
    const rect = vp.getBoundingClientRect();
    player.setBounds(rect, rect.width > 10 && rect.height > 10);
  }

  // ---- Card Renderers ----
  function makeVideoCard(v, options = {}) {
    const el = document.createElement('article');
    el.className = 'v-card';
    const progressPct = (options.progressSec && v.durationSec > 0)
      ? Math.min(100, Math.round((options.progressSec / v.durationSec) * 100))
      : 0;
    const subParts = [v.author, v.views, v.published].filter(Boolean).join(' · ');
    el.innerHTML = `
      <div class="v-thumb-wrap">
        <img loading="lazy" src="${esc(v.thumb || ytUrl.thumbUrl(v.id))}" alt="">
        ${v.duration ? `<span class="v-dur ${v.isLive ? 'live' : ''}">${esc(v.duration)}</span>` : ''}
        ${progressPct > 0 ? `<div class="v-progress"><i style="width:${progressPct}%"></i></div>` : ''}
      </div>
      <div class="v-info-row">
        ${v.avatar ? `<img class="v-avatar" loading="lazy" src="${esc(v.avatar)}" alt="">` : ''}
        <div class="v-text">
          <div class="v-title">${esc(v.title)}</div>
          <div class="v-sub">${esc(subParts)}</div>
        </div>
        <button type="button" class="v-more" aria-label="更多">⋮</button>
      </div>`;
    el.querySelector('.v-thumb-wrap').onclick = () => openVideo(v);
    el.querySelector('.v-text').onclick = () => openVideo(v);
    const av = el.querySelector('.v-avatar');
    if (av && (v.channelId || v.handle)) av.onclick = () => openChannel({ channelId: v.channelId, handle: v.handle, name: v.author, avatar: v.avatar });
    el.querySelector('.v-more').onclick = () => openVideoActions(v);
    return el;
  }

  function makeHorizontalCard(v, extraBtn) {
    const el = document.createElement('div');
    el.className = 'h-card';
    const sub = [v.author, v.views || v.published].filter(Boolean).join(' · ');
    el.innerHTML = `
      <div class="h-thumb">
        <img loading="lazy" src="${esc(v.thumb || ytUrl.thumbUrl(v.id))}" alt="">
        ${v.duration ? `<span class="v-dur ${v.isLive ? 'live' : ''}">${esc(v.duration)}</span>` : ''}
      </div>
      <div class="h-body">
        <div class="h-title">${esc(v.title)}</div>
        <div class="v-sub">${esc(sub)}</div>
      </div>`;
    el.querySelector('.h-thumb').onclick = () => openVideo(v);
    el.querySelector('.h-body').onclick = () => openVideo(v);
    if (extraBtn) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip-btn';
      b.textContent = extraBtn.label;
      b.onclick = extraBtn.onClick;
      el.appendChild(b);
    } else {
      const m = document.createElement('button');
      m.type = 'button';
      m.className = 'v-more';
      m.textContent = '⋮';
      m.onclick = () => openVideoActions(v);
      el.appendChild(m);
    }
    return el;
  }

  // ---- Action Sheet Helper ----
  function openInputDialog(title, placeholder, onSubmit) {
    $('inputTitle').textContent = title;
    const field = $('inputField');
    field.value = '';
    field.placeholder = placeholder || '';
    inputCallback = onSubmit;
    $('inputModal').showModal();
    setTimeout(() => field.focus(), 60);
  }

  function openActionSheet(title, actions) {
    $('actionTitle').textContent = title;
    const list = $('actionList');
    list.innerHTML = '';
    for (const act of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = act.label;
      if (act.selected) b.classList.add('selected');
      b.onclick = () => {
        $('actionModal').close();
        act.onClick();
      };
      list.appendChild(b);
    }
    $('actionModal').showModal();
  }

  function openVideoActions(v) {
    const actions = [
      { label: '▶ 立即播放', onClick: () => openVideo(v) },
      { label: '🎧 仅听音频播放', onClick: () => openVideo(v, { audioOnly: true }) },
      { label: '＋ 下一条播放', onClick: () => { library.addToQueue(v, true); toast('已插入队首'); } },
      { label: '＋ 加入播放队列', onClick: () => { library.addToQueue(v, false); toast('已加入播放队列'); } },
      { label: '☆ 收藏到分组...', onClick: () => openFolderPicker(v) },
      { label: '↓ 下载 MP4 视频', onClick: () => startDownload(v, library.getState().prefs.defaultQuality, 'video') },
      { label: '♪ 下载 M4A 纯音频', onClick: () => startDownload(v, 'best', 'audio') }
    ];
    if (v.channelId || v.handle) {
      actions.push({ label: '📺 查看频道：' + (v.author || v.handle || v.channelId), onClick: () => openChannel({ channelId: v.channelId, handle: v.handle, name: v.author, avatar: v.avatar }) });
    }
    actions.push({ label: '📋 复制视频链接', onClick: () => { platform.copyText(ytUrl.watchUrl(v.id)).catch(() => {}); toast('已复制链接'); } });
    openActionSheet(v.title || '视频操作', actions);
  }

  function openFolderPicker(v) {
    const folders = library.getState().folders;
    const held = new Set(library.foldersContaining(v.id));
    const actions = folders.map(f => ({
      label: (held.has(f.id) ? '✓ ' : '＋ ') + f.name + ' (' + f.items.length + ')',
      selected: held.has(f.id),
      onClick: () => {
        const added = library.toggleFavorite(f.id, v);
        toast(added ? '已收藏到「' + f.name + '」' : '已移出「' + f.name + '」');
        renderPlayerMeta();
      }
    }));
    openActionSheet('收藏到分组', actions);
  }

  async function startDownload(v, quality, mode) {
    toast('已加入下载队列...');
    const res = await downloadsUI.enqueue(v, quality || '1080', mode || 'video');
    if (res && res.error) toast('下载失败：' + res.error);
    else toast('已开始下载：' + (v.title || v.id));
  }

  // ---- Tab Navigation ----
  function switchTab(tab) {
    activeTab = tab;
    $('viewHome').hidden = tab !== 'home';
    $('viewSubs').hidden = tab !== 'subs';
    $('viewQueue').hidden = tab !== 'queue';
    $('viewMe').hidden = tab !== 'me';
    document.querySelectorAll('#bottomNav .nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'subs') renderSubsView();
    if (tab === 'queue') renderQueueView();
    if (tab === 'me') renderMeView();
  }

  // ---- Feed Loading (Home / Search / Channel) ----
  function showBanner(msg) {
    const b = $('feedBanner');
    b.hidden = !msg;
    b.textContent = msg || '';
  }

  function renderFeedList(append) {
    const grid = $('feedGrid');
    if (!append) grid.innerHTML = '';
    const startIdx = append ? grid.children.length : 0;
    const frag = document.createDocumentFragment();
    for (let i = startIdx; i < feedVideos.length; i++) {
      frag.appendChild(makeVideoCard(feedVideos[i]));
    }
    grid.appendChild(frag);
    $('loadMoreBtn').hidden = !feedContinuation;
    $('feedStatus').textContent = feedLoading ? '正在加载...' : (!feedVideos.length ? '暂无视频，请检查代理设置或切换分类' : '');
  }

  async function loadHomeFeed(category = activeCategory, append = false) {
    if (feedLoading && append) return;
    activeCategory = category;
    feedMode = 'home';
    $('homePills').hidden = false;
    $('searchFilters').hidden = true;
    $('channelHeader').hidden = true;
    document.querySelectorAll('#homePills .pill').forEach(p => p.classList.toggle('active', p.dataset.cat === category));

    const mySeq = ++feedSeq;
    feedLoading = true;
    if (!append) { feedVideos = []; feedContinuation = ''; showBanner(''); }
    renderFeedList(append);

    try {
      const raw = await platform.feed({
        kind: 'home',
        category,
        continuation: append ? feedContinuation : ''
      });
      if (mySeq !== feedSeq) return;
      if (raw && raw.error) {
        showBanner('加载失败：' + raw.error + '（请点击右上角 ⚙ 检查代理设置）');
      } else {
        const parsed = ytParser.parseFeed(raw);
        const existing = new Set(feedVideos.map(v => v.id));
        for (const v of parsed.videos) if (!existing.has(v.id)) feedVideos.push(v);
        feedContinuation = parsed.continuation || '';
      }
    } catch (e) {
      if (mySeq === feedSeq) showBanner('网络错误：' + (e && e.message || '连接失败'));
    } finally {
      if (mySeq === feedSeq) {
        feedLoading = false;
        renderFeedList(append);
      }
    }
  }

  async function runSearch(query, append = false) {
    const text = String(query || '').trim();
    if (!text) return;
    const direct = ytUrl.parseInput(text);
    if (!append && direct) {
      if (direct.kind === 'video') {
        openVideo({ id: direct.videoId, title: '视频 ' + direct.videoId, thumb: ytUrl.thumbUrl(direct.videoId) });
        return;
      }
      if (direct.kind === 'channel') {
        openChannel(direct);
        return;
      }
    }

    switchTab('home');
    feedMode = 'search';
    feedQuery = text;
    if (!append) library.addSearch(text);
    $('homePills').hidden = true;
    $('channelHeader').hidden = true;
    $('searchFilters').hidden = false;
    $('searchSummary').textContent = '搜索：' + text;
    $('suggestBox').hidden = true;

    const mySeq = ++feedSeq;
    feedLoading = true;
    if (!append) { feedVideos = []; feedContinuation = ''; showBanner(''); }
    renderFeedList(append);

    try {
      const raw = await platform.feed({
        kind: 'search',
        q: text,
        upload: $('filterUpload').value,
        duration: $('filterDuration').value,
        sort: $('filterSort').value,
        continuation: append ? feedContinuation : ''
      });
      if (mySeq !== feedSeq) return;
      if (raw && raw.error) {
        showBanner('搜索失败：' + raw.error);
      } else {
        const parsed = ytParser.parseFeed(raw);
        const existing = new Set(feedVideos.map(v => v.id));
        for (const v of parsed.videos) if (!existing.has(v.id)) feedVideos.push(v);
        feedContinuation = parsed.continuation || '';
      }
    } catch (e) {
      if (mySeq === feedSeq) showBanner('搜索出错：' + (e && e.message || '网络异常'));
    } finally {
      if (mySeq === feedSeq) {
        feedLoading = false;
        renderFeedList(append);
      }
    }
  }

  async function openChannel(ch, append = false) {
    if (!ch || (!ch.channelId && !ch.handle && !ch.vanity)) return;
    switchTab('home');
    if (!$('playerSheet').hidden && !player.snapshot().minimized) player.minimize();
    feedMode = 'channel';
    feedChannel = Object.assign({}, ch);
    $('homePills').hidden = true;
    $('searchFilters').hidden = true;
    $('channelHeader').hidden = false;
    renderChannelHeader();

    const mySeq = ++feedSeq;
    feedLoading = true;
    if (!append) { feedVideos = []; feedContinuation = ''; showBanner(''); }
    renderFeedList(append);

    try {
      const raw = await platform.feed({
        kind: 'channel',
        channelId: ch.channelId || '',
        handle: ch.handle || ch.vanity || '',
        continuation: append ? feedContinuation : ''
      });
      if (mySeq !== feedSeq) return;
      if (raw && raw.error) {
        showBanner('频道加载失败：' + raw.error);
      } else {
        const parsed = ytParser.parseChannel(raw, ch.channelId);
        feedChannel = Object.assign({}, feedChannel, parsed.channel);
        renderChannelHeader();
        const existing = new Set(feedVideos.map(v => v.id));
        for (const v of parsed.videos) if (!existing.has(v.id)) feedVideos.push(v);
        feedContinuation = parsed.continuation || '';
      }
    } catch (e) {
      if (mySeq === feedSeq) showBanner('频道请求异常：' + (e && e.message || ''));
    } finally {
      if (mySeq === feedSeq) {
        feedLoading = false;
        renderFeedList(append);
      }
    }
  }

  function renderChannelHeader() {
    if (!feedChannel) return;
    $('chAvatar').src = feedChannel.avatar || '';
    $('chName').textContent = feedChannel.name || feedChannel.handle || feedChannel.channelId || '频道';
    $('chMeta').textContent = [feedChannel.handle, feedChannel.subscribers].filter(Boolean).join(' · ');
    const subbed = library.isSubscribed(feedChannel.channelId);
    const btn = $('chSubBtn');
    btn.textContent = subbed ? '已订阅 ✓' : '订阅';
    btn.classList.toggle('primary', !subbed);
  }

  // ---- Subscriptions + RSS Feed ----
  async function renderSubsView(forceRefresh = false) {
    const subs = library.getState().subscriptions;
    const strip = $('subStrip');
    strip.innerHTML = '';
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = 'sub-chip' + (!activeSubFilter ? ' active' : '');
    allChip.innerHTML = '<div style="width:48px;height:48px;border-radius:50%;background:var(--accent-soft);color:var(--accent);display:grid;place-items:center;font-weight:800">全部</div><span>全部动态</span>';
    allChip.onclick = () => { activeSubFilter = ''; renderSubsView(true); };
    strip.appendChild(allChip);

    for (const ch of subs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sub-chip' + (activeSubFilter === ch.channelId ? ' active' : '');
      b.innerHTML = `<img src="${esc(ch.avatar || '')}" alt=""><span>${esc(ch.name)}</span>`;
      b.onclick = () => {
        if (activeSubFilter === ch.channelId) openChannel(ch);
        else { activeSubFilter = ch.channelId; renderSubsView(true); }
      };
      strip.appendChild(b);
    }

    const grid = $('subGrid');
    const st = $('subFeedStatus');
    if (!subs.length) {
      grid.innerHTML = '';
      st.textContent = '还没有订阅频道。观看视频或进入频道主页点击「订阅」，即可在此聚合最新动态。';
      return;
    }
    if (!forceRefresh && grid.children.length) return;

    const targetIds = activeSubFilter ? [activeSubFilter] : subs.slice(0, 15).map(s => s.channelId);
    st.textContent = '正在拉取订阅动态...';
    grid.innerHTML = '';
    try {
      const res = await platform.feed({ kind: 'rss', channelIds: targetIds.join(',') });
      const items = [];
      const feeds = (res && Array.isArray(res.feeds)) ? res.feeds : [];
      const subMap = new Map(subs.map(s => [s.channelId, s]));
      for (const f of feeds) {
        for (const v of ytParser.parseRss(f.xml || '')) {
          const ch = subMap.get(v.channelId);
          if (ch && ch.avatar) v.avatar = ch.avatar;
          items.push(v);
        }
      }
      items.sort((a, b) => (b.publishedMs || 0) - (a.publishedMs || 0));
      const frag = document.createDocumentFragment();
      for (const v of items) frag.appendChild(makeVideoCard(v));
      grid.appendChild(frag);
      st.textContent = items.length ? `已同步 ${targetIds.length} 个频道的 ${items.length} 条最新动态` : '暂未拉取到最新动态（请检查代理连通性）';
    } catch (e) {
      st.textContent = '拉取订阅动态失败：' + (e && e.message || '网络异常');
    }
  }

  // ---- Queue View ----
  function renderQueueView() {
    const q = library.getState().queue;
    $('navQueueCount').textContent = q.length ? String(q.length) : '';
    const list = $('queueList');
    list.innerHTML = '';
    if (!q.length) {
      list.innerHTML = '<div class="muted status-pad">播放队列为空，可在任意视频点击「＋ 队列」加入连播。</div>';
      return;
    }
    for (const v of q) {
      list.appendChild(makeHorizontalCard(v, {
        label: '移除',
        onClick: () => { library.removeFromQueue(v.id); renderQueueView(); }
      }));
    }
  }

  // ---- My Library (Favorites / History / Downloads) ----
  function renderMeView() {
    $('meFavorites').hidden = activeMeTab !== 'favorites';
    $('meHistory').hidden = activeMeTab !== 'history';
    $('meDownloads').hidden = activeMeTab !== 'downloads';
    document.querySelectorAll('#meTabs .sub-tab').forEach(b => b.classList.toggle('active', b.dataset.me === activeMeTab));

    if (activeMeTab === 'favorites') {
      const folders = library.getState().folders;
      if (!folders.some(f => f.id === activeFolderId)) activeFolderId = folders[0].id;
      const pills = $('folderPills');
      pills.innerHTML = '';
      for (const f of folders) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pill' + (f.id === activeFolderId ? ' active' : '');
        b.textContent = f.name + ' (' + f.items.length + ')';
        b.onclick = () => { activeFolderId = f.id; renderMeView(); };
        pills.appendChild(b);
      }
      $('delFolderBtn').hidden = (activeFolderId === 'watch_later' || activeFolderId === 'default');
      const cur = folders.find(f => f.id === activeFolderId);
      const grid = $('favGrid');
      grid.innerHTML = '';
      if (!cur || !cur.items.length) {
        grid.innerHTML = '<div class="muted status-pad">当前分组暂无收藏视频。</div>';
      } else {
        for (const v of cur.items) grid.appendChild(makeVideoCard(v));
      }
    } else if (activeMeTab === 'history') {
      const hist = library.getState().history;
      const list = $('historyList');
      list.innerHTML = '';
      if (!hist.length) {
        list.innerHTML = '<div class="muted status-pad">暂无观看历史。</div>';
      } else {
        for (const h of hist) {
          list.appendChild(makeHorizontalCard(h, {
            label: '删除',
            onClick: () => { library.removeHistory(h.id); renderMeView(); }
          }));
        }
      }
    } else if (activeMeTab === 'downloads') {
      downloadsUI.refresh();
      renderDownloads(downloadsUI.getState());
    }
  }

  function renderDownloads(dl) {
    const activeBox = $('dlActiveBox');
    if (dl.active) {
      activeBox.hidden = false;
      activeBox.innerHTML = `
        <div class="row-gap" style="justify-content:space-between">
          <b>${esc(dl.active.title || dl.active.videoId)}</b>
          <button type="button" class="chip-btn" id="dlCancelCur">取消</button>
        </div>
        <div class="muted small">${esc(dl.active.message || '下载中...')} (${Math.round(dl.active.progress || 0)}%)</div>
        <progress class="dl-bar" max="100" value="${Math.round(dl.active.progress || 0)}"></progress>`;
      $('dlCancelCur').onclick = () => downloadsUI.cancel(dl.active.id);
    } else {
      activeBox.hidden = true;
    }

    const wait = $('dlWaitingBox');
    wait.innerHTML = (dl.waiting && dl.waiting.length)
      ? '<div class="muted small status-pad">等待队列：' + dl.waiting.map(w => esc(w.title || w.videoId)).join('、') + '</div>'
      : '';

    const fail = $('dlFailedBox');
    fail.innerHTML = '';
    for (const f of (dl.failed || [])) {
      const row = document.createElement('div');
      row.className = 'dl-card';
      row.innerHTML = `<div><b>${esc(f.title || f.videoId)}</b> <span class="muted small">失败：${esc(f.error || '')}</span></div>`;
      const rb = document.createElement('button');
      rb.type = 'button'; rb.className = 'chip-btn'; rb.textContent = '重试';
      rb.onclick = () => downloadsUI.retry(f.id);
      row.appendChild(rb);
      fail.appendChild(row);
    }

    const comp = $('dlCompletedList');
    comp.innerHTML = '';
    const files = dl.completed || [];
    if (!files.length) {
      comp.innerHTML = '<div class="muted status-pad">暂无已下载文件。可在视频页点击「↓ 下载」离线保存视频或纯音频。</div>';
      return;
    }
    for (const item of files) {
      const v = {
        id: item.videoId || item.file,
        title: item.title || item.file,
        author: (item.mode === 'audio' ? 'M4A 音频' : 'MP4 视频') + (item.sizeText ? ' · ' + item.sizeText : ''),
        thumb: item.thumb || ytUrl.thumbUrl(item.videoId || '')
      };
      const card = makeHorizontalCard(v, {
        label: '删除',
        onClick: () => downloadsUI.removeFile(item.file)
      });
      card.querySelector('.h-thumb').onclick = () => openVideo(v, { offline: true, localFile: item.file, audioOnly: item.mode === 'audio' });
      card.querySelector('.h-body').onclick = () => openVideo(v, { offline: true, localFile: item.file, audioOnly: item.mode === 'audio' });
      comp.appendChild(card);
    }
  }

  // ---- Player UI ----
  function openVideo(video, options) {
    $('playerSheet').hidden = false;
    $('miniPlayer').hidden = true;
    showHud(true);
    player.open(video, options);
    requestAnimationFrame(syncViewportBounds);
  }

  function hideHud() {
    hudVisible = false;
    clearTimeout(hudTimer);
    $('playerGesture').classList.add('hud-hidden');
  }

  function showHud(autoHide = true) {
    hudVisible = true;
    $('playerGesture').classList.remove('hud-hidden');
    clearTimeout(hudTimer);
    if (autoHide && !seekingDrag) {
      hudTimer = setTimeout(() => {
        if (player.snapshot().playing && !seekingDrag) hideHud();
      }, 3000);
    }
  }

  function flashSeekToast(text) {
    const el = $('seekToast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.hidden = true; }, 750);
  }

  function renderPlayerMeta() {
    const st = player.snapshot();
    const v = st.video;
    if (!v) return;
    $('pTitle').textContent = v.title || '';
    $('pMeta').textContent = [v.views, v.published, v.likes ? '👍 ' + v.likes : ''].filter(Boolean).join(' · ');
    $('pChName').textContent = v.author || '未知频道';
    $('pChSubs').textContent = v.subscribers || '';
    $('pChAvatar').src = v.avatar || '';
    const subbed = library.isSubscribed(v.channelId);
    const sb = $('pSubToggleBtn');
    sb.textContent = subbed ? '已订阅 ✓' : '订阅';
    sb.classList.toggle('primary', !subbed);

    const fav = library.isFavorited(v.id);
    $('pFavBtn').textContent = fav ? '★ 已收藏' : '☆ 收藏';
    $('pFavBtn').classList.toggle('active', fav);

    const inQ = library.inQueue(v.id);
    $('pQueueBtn').textContent = inQ ? '✓ 已在队列' : '＋ 队列';
    $('pQueueBtn').classList.toggle('active', inQ);

    $('miniThumb').src = v.thumb || ytUrl.thumbUrl(v.id);
    $('miniTitle').textContent = v.title || '';
    $('miniAuthor').textContent = v.author || '';
  }

  function renderPlayerControls() {
    const st = player.snapshot();
    if (!st.video) return;
    $('pEngineBadge').textContent = st.sourceEngine || '';
    $('pPlayBtn').textContent = st.buffering ? '…' : (st.playing ? '❚❚' : '▶');
    $('miniPlayBtn').textContent = st.playing ? '❚❚' : '▶';
    $('pQualityBtn').textContent = st.audioOnly ? '音频' : (st.activeQuality || 'HD');
    $('pSpeedBtn').textContent = st.speed + 'x';
    $('pAudioToggleBtn').style.background = st.audioOnly ? 'var(--accent)' : '';
    $('pSubBtn').style.background = (st.subtitleVisible && st.subtitleTracks.length) ? 'var(--accent)' : '';

    $('nativeViewport').classList.toggle('embed-mode', st.usingEmbed);
    $('embedFrame').hidden = !st.usingEmbed;
    $('playerGesture').hidden = st.usingEmbed;
    $('audioPoster').hidden = !st.audioOnly || st.usingEmbed;
    if (st.audioOnly && st.video) $('audioPosterImg').src = st.video.thumb || ytUrl.thumbUrl(st.video.id);

    if (st.usingEmbed) {
      const targetUrl = ytUrl.embedUrl(st.video.id);
      if ($('embedFrame').src !== targetUrl) $('embedFrame').src = targetUrl;
    } else if ($('embedFrame').src) {
      $('embedFrame').removeAttribute('src');
    }

    $('pTimeCur').textContent = ytParser.formatDuration(st.positionSec);
    $('pTimeDur').textContent = st.durationSec > 0 ? ytParser.formatDuration(st.durationSec) : '--:--';
    if (!seekingDrag && st.durationSec > 0) {
      $('pSeek').value = String(Math.round((st.positionSec / st.durationSec) * 1000));
    }

    // Subtitles overlay
    const cue = st.activeCue;
    const subBox = $('subtitleOverlay');
    if (cue && !st.usingEmbed) {
      subBox.hidden = false;
      $('subPrimary').textContent = cue.primary || '';
      $('subPrimary').hidden = !cue.primary;
      $('subSecondary').textContent = cue.secondary || '';
      $('subSecondary').hidden = !cue.secondary;
    } else {
      subBox.hidden = true;
    }

    $('playerSheet').classList.toggle('fullscreen', st.fullscreen);
  }

  function renderPlayerDetail() {
    const st = player.snapshot();
    const detail = st.detail;
    if (!detail) return;
    $('pDescText').textContent = detail.video.description || '暂无简介';
    const chap = $('pChapters');
    chap.innerHTML = '';
    for (const c of (detail.chapters || [])) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chapter-btn';
      b.textContent = c.time + ' ' + c.title;
      b.onclick = () => { player.seekTo(c.startSec); toast('跳转：' + c.title); };
      chap.appendChild(b);
    }

    const rel = $('pRelatedList');
    rel.innerHTML = '';
    for (const r of (detail.related || [])) rel.appendChild(makeHorizontalCard(r));

    commentsUI.reset(detail.video.id, detail.commentsContinuation);
    $('pCommentsList').innerHTML = '';
    $('pCommentCount').textContent = '';
    if (detail.commentsContinuation) {
      // Preload first batch of comments immediately upon opening the video
      $('pCommentCount').textContent = '(…)';
      loadCommentsBatch();
    } else {
      $('pCommentsStatus').textContent = '该视频暂未开放评论或无评论';
      $('pCommentsMore').hidden = true;
    }
  }

  async function loadCommentsBatch() {
    if (commentsUI.isLoading() || !commentsUI.hasMore()) return;
    $('pCommentsStatus').textContent = '正在加载评论...';
    $('pCommentsMore').hidden = true;
    await commentsUI.loadMore();
    renderComments();
  }

  function renderComments() {
    const list = $('pCommentsList');
    const items = commentsUI.getItems();
    list.innerHTML = '';
    $('pCommentCount').textContent = items.length ? '(' + items.length + (commentsUI.hasMore() ? '+' : '') + ')' : '';
    for (const c of items) {
      const row = document.createElement('div');
      row.className = 'comment-item';
      row.innerHTML = `
        <img class="v-avatar" loading="lazy" src="${esc(c.avatar || '')}" alt="">
        <div class="comment-body">
          <div class="comment-meta"><b>${esc(c.author)}</b><span>${esc(c.published)}</span></div>
          <div class="comment-text">${esc(c.text)}</div>
          <div class="comment-foot">
            ${c.likes ? `<span>👍 ${esc(c.likes)}</span>` : ''}
          </div>
        </div>`;
      const foot = row.querySelector('.comment-foot');
      if (c.replyContinuation || (c.replies && c.replies.length)) {
        const rb = document.createElement('button');
        rb.type = 'button';
        rb.className = 'reply-btn';
        rb.textContent = (c.replies && c.replies.length)
          ? (c.replyContinuation ? '加载更多回复' : `已展开 ${c.replies.length} 条回复`)
          : `展开回复${c.replyCount ? ' (' + c.replyCount + ')' : ''}`;
        rb.onclick = async () => {
          if (!c.replyContinuation) return;
          rb.textContent = '加载中...';
          await commentsUI.loadReplies(c);
          renderComments();
        };
        foot.appendChild(rb);
      }
      if (c.replies && c.replies.length) {
        const repBox = document.createElement('div');
        repBox.className = 'reply-list';
        for (const r of c.replies) {
          const rr = document.createElement('div');
          rr.innerHTML = `<div class="comment-meta"><b>${esc(r.author)}</b><span>${esc(r.published)}</span></div><div class="comment-text">${esc(r.text)}</div>`;
          repBox.appendChild(rr);
        }
        row.querySelector('.comment-body').appendChild(repBox);
      }
      list.appendChild(row);
    }
    $('pCommentsMore').hidden = !commentsUI.hasMore();
    $('pCommentsStatus').textContent = items.length ? '' : '暂无评论';
  }

  player.onUpdate((type) => {
    const st = player.snapshot();
    if (type === 'open') {
      $('pDescBox').hidden = true;
      $('pDescText').textContent = '';
      $('pChapters').innerHTML = '';
      $('pRelatedList').innerHTML = '<div class="muted status-pad">正在加载相关推荐...</div>';
      $('pCommentsList').innerHTML = '';
      $('pCommentCount').textContent = '';
      $('pCommentsMore').hidden = true;
      $('pCommentsStatus').textContent = '正在加载评论...';
      commentsUI.reset(st.video ? st.video.id : '', '');
      renderPlayerMeta();
      renderPlayerControls();
      syncViewportBounds();
    } else if (type === 'detail') {
      renderPlayerMeta();
      renderPlayerDetail();
    } else if (type === 'minimize') {
      $('playerSheet').hidden = true;
      $('miniPlayer').hidden = !st.video;
      syncViewportBounds();
      renderPlayerMeta();
      renderPlayerControls();
    } else if (type === 'expand') {
      $('playerSheet').hidden = false;
      $('miniPlayer').hidden = true;
      renderPlayerControls();
      requestAnimationFrame(syncViewportBounds);
    } else if (type === 'close') {
      $('playerSheet').hidden = true;
      $('miniPlayer').hidden = true;
      $('embedFrame').removeAttribute('src');
      syncViewportBounds();
    } else if (type === 'fullscreen') {
      renderPlayerControls();
      requestAnimationFrame(syncViewportBounds);
      setTimeout(syncViewportBounds, 160);
      setTimeout(syncViewportBounds, 380);
    } else if (type === 'ready') {
      renderPlayerControls();
      showHud(true);
      requestAnimationFrame(syncViewportBounds);
    } else if (type === 'embed' || type === 'state') {
      renderPlayerControls();
      requestAnimationFrame(syncViewportBounds);
    } else {
      renderPlayerControls();
    }
  });

  // ---- Search Suggestions ----
  async function updateSuggestions(q) {
    const box = $('suggestBox');
    const text = String(q || '').trim();
    const history = library.getState().searches;
    let items = [];
    if (!text) {
      items = history.slice(0, 8).map(h => ({ text: h, tag: '历史' }));
    } else {
      try {
        const res = await platform.feed({ kind: 'suggest', q: text });
        const list = ytParser.parseSuggestions(res && res.data);
        items = list.map(s => ({ text: s, tag: '搜索' }));
      } catch {}
    }
    if (!items.length) { box.hidden = true; return; }
    box.innerHTML = '';
    for (const item of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'suggest-item';
      b.innerHTML = `<span style="flex:1">${esc(item.text)}</span><span class="tag">${esc(item.tag)}</span>`;
      b.onclick = () => {
        $('searchInput').value = item.text;
        box.hidden = true;
        runSearch(item.text);
      };
      box.appendChild(b);
    }
    box.hidden = false;
  }

  // ---- Settings ----
  function openSettings() {
    const p = library.getState().prefs;
    $('envBanner').textContent = `MyUT v0.3.0 · ${platform.name}`;
    $('prefTheme').value = p.theme || 'dark';
    $('prefProxyMode').value = p.proxyMode || 'system';
    $('prefProxyType').value = p.proxyType || 'http';
    $('prefProxyHost').value = p.proxyHost || '127.0.0.1';
    $('prefProxyPort').value = String(p.proxyPort || 7890);
    $('manualProxyFields').hidden = (p.proxyMode !== 'manual');
    $('prefQuality').value = p.defaultQuality || '1080';
    $('prefSubEnabled').checked = !!p.subtitleEnabled;
    $('prefBilingual').checked = !!p.bilingualEnabled;
    $('prefBgPlay').checked = !!p.bgPlay;
    $('prefAutoPip').checked = !!p.autoPip;
    $('prefRecordHistory').checked = !!p.recordHistory;
    $('prefSaveSearch').checked = !!p.saveSearch;
    $('proxyTestStatus').textContent = '';
    updater.syncPrefs();
    $('settingsModal').showModal();
  }

  async function pushProxyConfig() {
    const p = library.getState().prefs;
    return platform.setProxy({
      mode: p.proxyMode,
      type: p.proxyType,
      host: p.proxyHost,
      port: Number(p.proxyPort) || 7890
    }).catch(() => ({ ok: false }));
  }

  // ---- Bind Events ----
  function bindEvents() {
    $('brandBtn').onclick = () => { switchTab('home'); loadHomeFeed('home', false); };
    $('settingsBtn').onclick = openSettings;
    $('settingsClose').onclick = () => $('settingsModal').close();
    $('actionClose').onclick = () => $('actionModal').close();
    $('inputCancel').onclick = () => { inputCallback = null; $('inputModal').close(); };
    $('inputForm').onsubmit = e => {
      e.preventDefault();
      const val = $('inputField').value.trim();
      const cb = inputCallback;
      inputCallback = null;
      $('inputModal').close();
      if (val && cb) cb(val);
    };

    $('searchForm').onsubmit = e => { e.preventDefault(); runSearch($('searchInput').value); };
    $('searchInput').onfocus = () => updateSuggestions($('searchInput').value);
    $('searchInput').oninput = () => {
      const val = $('searchInput').value;
      $('searchClear').hidden = !val;
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => updateSuggestions(val), 220);
    };
    $('searchClear').onclick = () => { $('searchInput').value = ''; $('searchClear').hidden = true; $('suggestBox').hidden = true; };
    document.addEventListener('click', e => {
      if (!e.target.closest('#searchForm') && !e.target.closest('#suggestBox')) $('suggestBox').hidden = true;
    });

    $('filterUpload').onchange = () => runSearch(feedQuery);
    $('filterDuration').onchange = () => runSearch(feedQuery);
    $('filterSort').onchange = () => runSearch(feedQuery);
    $('searchExitBtn').onclick = () => loadHomeFeed(activeCategory, false);

    document.querySelectorAll('#homePills .pill').forEach(p => {
      p.onclick = () => loadHomeFeed(p.dataset.cat, false);
    });
    $('loadMoreBtn').onclick = () => {
      if (feedMode === 'search') runSearch(feedQuery, true);
      else if (feedMode === 'channel' && feedChannel) openChannel(feedChannel, true);
      else loadHomeFeed(activeCategory, true);
    };

    $('chSubBtn').onclick = () => {
      if (!feedChannel || !feedChannel.channelId) return;
      const subbed = library.toggleSubscription(feedChannel);
      renderChannelHeader();
      toast(subbed ? '已订阅频道' : '已取消订阅');
    };
    $('chBackBtn').onclick = () => loadHomeFeed(activeCategory, false);

    document.querySelectorAll('#bottomNav .nav-btn').forEach(b => {
      b.onclick = () => switchTab(b.dataset.tab);
    });

    $('subRefreshBtn').onclick = () => renderSubsView(true);
    $('subAddBtn').onclick = () => {
      openInputDialog('添加订阅频道', '输入 @handle、UC开头的频道ID 或频道链接', input => {
        const parsed = ytUrl.parseInput(input);
        if (parsed && parsed.kind === 'channel') openChannel(parsed);
        else runSearch(input);
      });
    };

    $('queuePlayAllBtn').onclick = () => {
      const q = library.getState().queue;
      if (q.length) openVideo(q[0]);
      else toast('播放队列为空');
    };
    $('queueClearBtn').onclick = () => { library.clearQueue(); renderQueueView(); toast('已清空队列'); };

    document.querySelectorAll('#meTabs .sub-tab').forEach(b => {
      b.onclick = () => { activeMeTab = b.dataset.me; renderMeView(); };
    });
    $('newFolderBtn').onclick = () => {
      openInputDialog('新建收藏分组', '输入分组名称（最多 40 字）', name => {
        const f = library.createFolder(name);
        if (f) { activeFolderId = f.id; renderMeView(); toast('已创建分组「' + f.name + '」'); }
      });
    };
    $('delFolderBtn').onclick = () => {
      if (library.deleteFolder(activeFolderId)) { activeFolderId = 'watch_later'; renderMeView(); toast('已删除分组'); }
    };
    $('clearHistoryBtn').onclick = () => { library.clearHistory(); renderMeView(); toast('已清空历史'); };

    $('dlAddBtn').onclick = () => {
      const parsed = ytUrl.parseInput($('dlUrlInput').value);
      if (!parsed || parsed.kind !== 'video') { toast('请输入有效的 YouTube 视频链接'); return; }
      startDownload({ id: parsed.videoId, title: '视频 ' + parsed.videoId }, library.getState().prefs.defaultQuality, $('dlModeSelect').value);
      $('dlUrlInput').value = '';
    };
    $('dlRefreshBtn').onclick = () => downloadsUI.refresh();

    // Player gestures & controls
    $('playerGesture').addEventListener('pointerdown', e => {
      if (hudVisible && e.target.closest('button, input')) return;
      wasLongPress = false;
      const st = player.snapshot();
      speedBeforeHold = st.speed;
      longPressTimer = setTimeout(() => {
        wasLongPress = true;
        player.setSpeed(2);
        flashSeekToast('2x 倍速播放中');
      }, 450);
    });
    const endHold = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
        if (wasLongPress && player.snapshot().speed === 2 && speedBeforeHold !== 2) {
          player.setSpeed(speedBeforeHold);
        }
      }
    };
    $('playerGesture').addEventListener('pointerup', endHold);
    $('playerGesture').addEventListener('pointercancel', endHold);
    $('playerGesture').addEventListener('click', e => {
      if (wasLongPress) { wasLongPress = false; return; }
      if (hudVisible && e.target.closest('button, input')) return;
      const rect = $('playerGesture').getBoundingClientRect();
      const relX = (e.clientX - rect.left) / rect.width;
      const side = relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'mid';
      const now = Date.now();
      if (now - lastTapTime < 280 && side === lastTapSide) {
        clearTimeout(singleTapTimer);
        lastTapTime = 0;
        if (side === 'left') { player.seekBy(-10); flashSeekToast('⏪ -10 秒'); }
        else if (side === 'right') { player.seekBy(10); flashSeekToast('⏩ +10 秒'); }
        else { player.togglePlay(); }
        return;
      }
      lastTapTime = now;
      lastTapSide = side;
      clearTimeout(singleTapTimer);
      singleTapTimer = setTimeout(() => {
        if (hudVisible) hideHud();
        else showHud(true);
      }, 240);
    });

    $('pMinimizeBtn').onclick = () => {
      if (player.snapshot().fullscreen) player.toggleFullscreen();
      else player.minimize();
    };
    $('pBackBtn').onclick = () => player.minimize();
    $('pPlayBtn').onclick = () => { player.togglePlay(); showHud(true); };
    $('pRewBtn').onclick = () => { player.seekBy(-10); flashSeekToast('⏪ -10 秒'); showHud(true); };
    $('pFwdBtn').onclick = () => { player.seekBy(10); flashSeekToast('⏩ +10 秒'); showHud(true); };
    $('pFullBtn').onclick = () => { player.toggleFullscreen(); showHud(true); };
    $('pPipBtn').onclick = () => player.enterPip();
    $('pAudioToggleBtn').onclick = () => {
      const st = player.snapshot();
      player.switchQuality(st.activeQuality, !st.audioOnly);
      toast(!st.audioOnly ? '已切换纯音频模式' : '已恢复视频画面');
    };
    $('pQualityBtn').onclick = () => {
      const st = player.snapshot();
      const qs = st.streams.length ? st.streams : ['1080p', '720p', '480p', '360p'];
      openActionSheet('选择画质', [
        ...qs.map(q => ({
          label: q,
          selected: !st.audioOnly && st.activeQuality === q,
          onClick: () => player.switchQuality(q, false)
        })),
        { label: '🎧 纯音频省流模式', selected: st.audioOnly, onClick: () => player.switchQuality('audio', true) }
      ]);
    };
    $('pSpeedBtn').onclick = () => {
      const st = player.snapshot();
      openActionSheet('播放倍速', [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(r => ({
        label: r + 'x',
        selected: st.speed === r,
        onClick: () => player.setSpeed(r)
      })));
    };
    $('pSubBtn').onclick = () => {
      const st = player.snapshot();
      const actions = [
        { label: '关闭字幕', selected: !st.subtitleVisible, onClick: () => player.selectSubtitle(-1) },
        {
          label: (st.bilingual ? '✓ ' : '') + '双语模式（原文字幕 + 中文翻译）',
          selected: st.bilingual,
          onClick: () => player.selectSubtitle(st.activeTrackIndex >= 0 ? st.activeTrackIndex : 0, !st.bilingual)
        }
      ];
      st.subtitleTracks.forEach((t, idx) => {
        actions.push({
          label: `${t.name}${t.isAuto ? '（自动生成）' : ''}`,
          selected: st.subtitleVisible && st.activeTrackIndex === idx,
          onClick: () => player.selectSubtitle(idx)
        });
      });
      if (!st.subtitleTracks.length) actions.push({ label: '该视频未提供字幕轨', onClick: () => {} });
      openActionSheet('字幕与双语翻译', actions);
    };

    $('pSeek').oninput = () => {
      seekingDrag = true;
      clearTimeout(hudTimer);
      const st = player.snapshot();
      if (st.durationSec > 0) {
        $('pTimeCur').textContent = ytParser.formatDuration((Number($('pSeek').value) / 1000) * st.durationSec);
      }
    };
    $('pSeek').onchange = () => {
      const st = player.snapshot();
      seekingDrag = false;
      if (st.durationSec > 0) player.seekTo((Number($('pSeek').value) / 1000) * st.durationSec);
      showHud(true);
    };

    $('pChannelTap').onclick = () => {
      const v = player.snapshot().video;
      if (v && (v.channelId || v.handle)) openChannel({ channelId: v.channelId, handle: v.handle, name: v.author, avatar: v.avatar });
    };
    $('pSubToggleBtn').onclick = () => {
      const v = player.snapshot().video;
      if (!v || !v.channelId) { toast('暂未获取到频道 ID'); return; }
      const subbed = library.toggleSubscription({ channelId: v.channelId, name: v.author, avatar: v.avatar });
      renderPlayerMeta();
      toast(subbed ? '已订阅 ' + v.author : '已取消订阅');
    };
    $('pFavBtn').onclick = () => { const v = player.snapshot().video; if (v) openFolderPicker(v); };
    $('pQueueBtn').onclick = () => {
      const v = player.snapshot().video;
      if (!v) return;
      if (library.inQueue(v.id)) { library.removeFromQueue(v.id); toast('已移出队列'); }
      else { library.addToQueue(v); toast('已加入播放队列'); }
      renderPlayerMeta();
    };
    $('pDlBtn').onclick = () => {
      const v = player.snapshot().video;
      if (!v) return;
      openActionSheet('选择下载格式', [
        { label: '📥 1080p MP4 视频', onClick: () => startDownload(v, '1080', 'video') },
        { label: '📥 720p MP4 视频', onClick: () => startDownload(v, '720', 'video') },
        { label: '📥 最佳可用画质', onClick: () => startDownload(v, 'best', 'video') },
        { label: '🎵 仅下载音频 (M4A)', onClick: () => startDownload(v, 'best', 'audio') }
      ]);
    };
    $('pNextBtn').onclick = () => player.playNext();
    $('pDescToggleBtn').onclick = () => { $('pDescBox').hidden = !$('pDescBox').hidden; };
    $('pOpenExtBtn').onclick = () => {
      const v = player.snapshot().video;
      if (v) platform.openExternal(ytUrl.watchUrl(v.id)).catch(() => {});
    };

    document.querySelectorAll('#playerTabs .sub-tab').forEach(b => {
      b.onclick = () => {
        const tab = b.dataset.ptab;
        document.querySelectorAll('#playerTabs .sub-tab').forEach(x => x.classList.toggle('active', x.dataset.ptab === tab));
        $('pRelatedList').hidden = tab !== 'related';
        $('pCommentsPane').hidden = tab !== 'comments';
        if (tab === 'comments' && !commentsUI.getItems().length && commentsUI.hasMore()) {
          loadCommentsBatch();
        }
      };
    });
    $('pCommentsMore').onclick = () => loadCommentsBatch();

    // Mini Player
    $('miniThumb').onclick = () => player.expand();
    $('miniInfo').onclick = () => player.expand();
    $('miniPlayBtn').onclick = () => player.togglePlay();
    $('miniNextBtn').onclick = () => player.playNext();
    $('miniCloseBtn').onclick = () => player.close();

    // Settings bindings
    $('prefTheme').onchange = () => { library.updatePrefs({ theme: $('prefTheme').value }); applyTheme(); };
    $('prefProxyMode').onchange = () => { $('manualProxyFields').hidden = ($('prefProxyMode').value !== 'manual'); };
    $('proxySaveTestBtn').onclick = async () => {
      library.updatePrefs({
        proxyMode: $('prefProxyMode').value,
        proxyType: $('prefProxyType').value,
        proxyHost: $('prefProxyHost').value.trim() || '127.0.0.1',
        proxyPort: Number($('prefProxyPort').value) || 7890
      });
      $('proxyTestStatus').textContent = '正在测试 YouTube 连通性...';
      await pushProxyConfig();
      const res = await platform.proxyTest().catch(e => ({ ok: false, error: e && e.message }));
      $('proxyTestStatus').textContent = res && res.ok
        ? `连通正常 (${res.latencyMs || 0} ms)`
        : `连接失败：${res && res.error || '请检查代理地址与端口'}`;
    };
    $('prefQuality').onchange = () => library.updatePrefs({ defaultQuality: $('prefQuality').value });
    $('prefSubEnabled').onchange = () => library.updatePrefs({ subtitleEnabled: $('prefSubEnabled').checked });
    $('prefBilingual').onchange = () => library.updatePrefs({ bilingualEnabled: $('prefBilingual').checked });
    $('prefBgPlay').onchange = () => library.updatePrefs({ bgPlay: $('prefBgPlay').checked });
    $('prefAutoPip').onchange = () => library.updatePrefs({ autoPip: $('prefAutoPip').checked });
    $('prefRecordHistory').onchange = () => library.updatePrefs({ recordHistory: $('prefRecordHistory').checked });
    $('prefSaveSearch').onchange = () => library.updatePrefs({ saveSearch: $('prefSaveSearch').checked });
    $('clearSearchesBtn').onclick = () => { library.clearSearches(); toast('已清空搜索历史'); };
    $('clearCoversBtn').onclick = () => { platform.clearCovers().catch(() => {}); toast('已清空封面缓存'); };

    library.subscribe((kind) => {
      if (kind === 'queue' || kind === 'load') renderQueueView();
      if (kind === 'prefs' || kind === 'load') applyTheme();
    });
    downloadsUI.onUpdate(renderDownloads);
    window.addEventListener('resize', syncViewportBounds);

    // Handle Android back button via native event
    platform.onNativeEvent((ev) => {
      if (ev === 'back') {
        for (const id of ['inputModal', 'actionModal', 'updateDialog', 'settingsModal']) {
          const dlg = $(id);
          if (dlg && dlg.open) { dlg.close(); return; }
        }
        const st = player.snapshot();
        if (st.fullscreen) { player.toggleFullscreen(); return; }
        if (!$('playerSheet').hidden && !st.minimized) { player.minimize(); return; }
        if (activeTab !== 'home') { switchTab('home'); return; }
        if (feedMode !== 'home') { loadHomeFeed(activeCategory, false); return; }
        platform.minimizeApp().catch(() => {});
      }
    });
  }

  async function boot() {
    bindEvents();
    updater.init(toast);
    await library.load();
    applyTheme();
    await pushProxyConfig();
    renderQueueView();
    loadHomeFeed('home', false);
    updater.maybeAutoCheck();
  }

  boot();
})();
