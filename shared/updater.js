// In-app GitHub Releases updater (18566268089/YouTubeLine) for Android & iOS.
const updater = (() => {
  const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const LAST_CHECK_KEY = 'myut_last_update_check';
  let latestInfo = null;
  let pollTimer = null;
  let checking = false;
  let autoChecked = false;
  let toastFn = () => {};

  const $ = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function setStatus(text) {
    const el = $('updateStatus');
    if (el) el.textContent = text || '';
  }

  function setPill(text, isNew) {
    const el = $('updatePill');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.classList.toggle('is-new', !!isNew);
  }

  function setProgress(pct, label) {
    const wrap = $('updateProgressWrap');
    const bar = $('updateProgressBar');
    const txt = $('updateProgressText');
    if (!wrap || !bar || !txt) return;
    if (pct == null) { wrap.hidden = true; return; }
    wrap.hidden = false;
    bar.value = Math.max(0, Math.min(100, Math.round(pct)));
    txt.textContent = label || '';
  }

  function setActions({ download, cancel, install, openUrl }) {
    const dl = $('updateDownloadBtn');
    const can = $('updateCancelBtn');
    const ins = $('updateInstallBtn');
    const open = $('updateOpenBtn');
    const row = $('updateActionRow');
    if (dl) {
      dl.hidden = !download;
      dl.textContent = platform.isIOS ? '下载新版 IPA ↗' : '下载更新';
    }
    if (can) can.hidden = !cancel;
    if (ins) ins.hidden = !install;
    if (open) {
      open.hidden = !openUrl;
      open.onclick = () => { if (openUrl) platform.openExternal(openUrl).catch(() => {}); };
    }
    if (row) row.hidden = !(download || cancel || install || openUrl);
  }

  function stopPoll() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  async function refreshStatus(fromDownload) {
    if (!platform.update) return null;
    try {
      const s = await platform.update({ op: 'status' });
      if (!s || s.ok === false) return s;
      if (s.state === 'downloading') {
        const pct = Number(s.progress) || 0;
        const sizeText = s.total > 0 ? `${fmtSize(s.downloaded)} / ${fmtSize(s.total)}` : fmtSize(s.downloaded);
        setStatus(`正在下载更新${s.version ? ' v' + s.version : ''}…`);
        setProgress(pct, `${pct}%${sizeText ? ' · ' + sizeText : ''}`);
        setActions({ cancel: true, openUrl: latestInfo && latestInfo.htmlUrl });
      } else if (s.state === 'verifying') {
        setStatus('正在校验安装包 SHA-256 完整性…');
        setProgress(100, '校验中…');
        setActions({ openUrl: latestInfo && latestInfo.htmlUrl });
      } else if (s.state === 'ready') {
        stopPoll();
        setStatus(`新版本${s.version ? ' v' + s.version : ''} 已下载完成，点击「立即安装」`);
        setProgress(100, '校验通过 · 等待安装');
        setActions({ install: true, openUrl: latestInfo && latestInfo.htmlUrl });
        if (fromDownload) toastFn('更新包已就绪，点击「立即安装」');
      } else if (s.state === 'error') {
        stopPoll();
        setStatus(s.error || '下载更新失败，可填写镜像前缀或前往发布页下载');
        setProgress(null);
        setActions({ download: !!(latestInfo && latestInfo.assetUrl), openUrl: latestInfo && latestInfo.htmlUrl });
      } else {
        stopPoll();
        setProgress(null);
        if (latestInfo && latestInfo.hasUpdate) {
          setActions({ download: !!latestInfo.assetUrl, openUrl: latestInfo.htmlUrl });
        }
      }
      return s;
    } catch {
      return null;
    }
  }

  function openUpdateDialog(info) {
    const dlg = $('updateDialog');
    if (!dlg || !info) return;
    $('updateDlgTitle').textContent = `发现新版本 v${info.latest}${info.prerelease ? '（测试版）' : ''}`;
    const parts = [`当前 v${info.current}`];
    if (info.assetName) parts.push(info.assetName);
    if (info.assetSize > 0) parts.push(fmtSize(info.assetSize));
    $('updateDlgMeta').textContent = parts.join(' · ');
    $('updateDlgNotes').textContent = (info.notes || '').trim() || '包含功能更新与体验优化。';
    const dlBtn = $('updateDlgDownload');
    if (dlBtn) {
      dlBtn.hidden = !info.assetUrl;
      dlBtn.textContent = platform.isIOS ? '获取新版 IPA ↗' : '立即下载更新';
    }
    const openBtn = $('updateDlgOpen');
    if (openBtn) {
      openBtn.hidden = !info.htmlUrl;
      openBtn.onclick = () => {
        dlg.close();
        if (info.htmlUrl) platform.openExternal(info.htmlUrl).catch(() => {});
      };
    }
    if (!dlg.open) dlg.showModal();
  }

  async function check(silent = false) {
    if (!platform.update || checking) return null;
    checking = true;
    const btn = $('checkUpdateBtn');
    if (btn) btn.disabled = true;
    if (!silent) setStatus('正在检查 GitHub Releases 更新…');
    try {
      const prefs = library.getState().prefs;
      const res = await platform.update({
        op: 'check',
        prerelease: !!prefs.updatePrerelease,
        proxy: prefs.updateProxy || ''
      });
      if (!res || !res.ok) {
        if (!silent) setStatus((res && res.error) || '检查更新失败，请检查代理或配置下载镜像前缀');
        return res;
      }
      latestInfo = res;
      try { localStorage.setItem(LAST_CHECK_KEY, String(Date.now())); } catch {}
      if (res.hasUpdate) {
        const sizeTip = res.assetSize > 0 ? `（${fmtSize(res.assetSize)}）` : '';
        setPill('新版本 v' + res.latest, true);
        setStatus(`发现新版本 v${res.latest}${sizeTip}${res.prerelease ? ' · 测试版' : ''}`);
        setActions({ download: !!res.assetUrl, openUrl: res.htmlUrl });
        if (!silent || prefs.ignoredUpdateVersion !== res.latest) {
          openUpdateDialog(res);
        }
      } else {
        setPill('已是最新', false);
        setStatus(`当前已是最新版本（v${res.current}）`);
        setProgress(null);
        setActions({ openUrl: res.htmlUrl });
        if (!silent) toastFn(`当前已是最新版本 v${res.current}`);
      }
      return res;
    } catch (e) {
      if (!silent) setStatus('检查更新失败：' + (e && e.message || '网络异常'));
      return null;
    } finally {
      checking = false;
      if (btn) btn.disabled = false;
    }
  }

  async function download() {
    if (!latestInfo || !latestInfo.assetUrl) {
      if (latestInfo && latestInfo.htmlUrl) {
        platform.openExternal(latestInfo.htmlUrl).catch(() => {});
      } else {
        toastFn('当前发布页未找到适配本机的安装包');
      }
      return;
    }
    const dlg = $('updateDialog');
    if (dlg && dlg.open) dlg.close();

    // iOS cannot self-install an IPA in-app; open the direct download or release page externally
    if (platform.isIOS) {
      const prefs = library.getState().prefs;
      const prefix = (prefs.updateProxy || '').trim();
      const target = prefix && /^https:\/\//i.test(prefix)
        ? (prefix.endsWith('/') ? prefix : prefix + '/') + latestInfo.assetUrl
        : latestInfo.assetUrl;
      platform.openExternal(target).catch(() => {});
      toastFn('已打开新版 IPA 下载链接');
      return;
    }

    setStatus('正在连接下载服务器…');
    setProgress(0, '准备下载…');
    setActions({ cancel: true, openUrl: latestInfo.htmlUrl });
    try {
      const prefs = library.getState().prefs;
      const res = await platform.update({
        op: 'download',
        url: latestInfo.assetUrl,
        name: latestInfo.assetName,
        size: latestInfo.assetSize || 0,
        sha256: latestInfo.sha256 || '',
        version: latestInfo.latest || '',
        proxy: prefs.updateProxy || ''
      });
      if (!res || res.ok === false) {
        setStatus((res && res.error) || '无法启动下载');
        setProgress(null);
        setActions({ download: true, openUrl: latestInfo.htmlUrl });
        return;
      }
      stopPoll();
      pollTimer = setInterval(() => refreshStatus(true), 400);
      refreshStatus(false);
    } catch (e) {
      setStatus('启动下载失败：' + (e && e.message || '网络异常'));
      setProgress(null);
      setActions({ download: true, openUrl: latestInfo.htmlUrl });
    }
  }

  async function cancel() {
    stopPoll();
    await platform.update({ op: 'cancel' }).catch(() => {});
    setStatus('已取消下载');
    setProgress(null);
    setActions({ download: !!(latestInfo && latestInfo.assetUrl), openUrl: latestInfo && latestInfo.htmlUrl });
  }

  async function install() {
    const res = await platform.update({ op: 'install' }).catch(e => ({ ok: false, error: e && e.message || '安装失败' }));
    if (!res || res.ok === false) {
      const msg = (res && res.error) || '无法拉起系统安装器';
      setStatus(msg);
      toastFn(msg);
      return;
    }
    setStatus('已拉起系统安装器，请按提示完成更新');
  }

  function syncPrefs() {
    const p = library.getState().prefs;
    const autoEl = $('prefAutoUpdate');
    const preEl = $('prefUpdatePre');
    const proxyEl = $('prefUpdateProxy');
    if (autoEl) autoEl.checked = p.autoCheckUpdate !== false;
    if (preEl) preEl.checked = !!p.updatePrerelease;
    if (proxyEl) proxyEl.value = p.updateProxy || '';
  }

  function init(showToast) {
    if (typeof showToast === 'function') toastFn = showToast;
    const checkBtn = $('checkUpdateBtn');
    if (checkBtn) checkBtn.onclick = () => check(false);
    const dlBtn = $('updateDownloadBtn');
    if (dlBtn) dlBtn.onclick = () => download();
    const canBtn = $('updateCancelBtn');
    if (canBtn) canBtn.onclick = () => cancel();
    const insBtn = $('updateInstallBtn');
    if (insBtn) insBtn.onclick = () => install();

    const dlgDl = $('updateDlgDownload');
    if (dlgDl) dlgDl.onclick = () => download();
    const dlgLater = $('updateDlgLater');
    if (dlgLater) dlgLater.onclick = () => { const d = $('updateDialog'); if (d) d.close(); };
    const dlgSkip = $('updateDlgSkip');
    if (dlgSkip) dlgSkip.onclick = () => {
      if (latestInfo && latestInfo.latest) {
        library.updatePrefs({ ignoredUpdateVersion: latestInfo.latest });
        toastFn('已忽略 v' + latestInfo.latest + ' 提醒');
      }
      const d = $('updateDialog');
      if (d) d.close();
    };

    const autoEl = $('prefAutoUpdate');
    if (autoEl) autoEl.onchange = () => library.updatePrefs({ autoCheckUpdate: autoEl.checked });
    const preEl = $('prefUpdatePre');
    if (preEl) preEl.onchange = () => library.updatePrefs({ updatePrerelease: preEl.checked });
    const proxyEl = $('prefUpdateProxy');
    if (proxyEl) proxyEl.onchange = () => {
      const val = proxyEl.value.trim();
      if (val && !/^https:\/\//i.test(val)) {
        toastFn('镜像前缀必须以 https:// 开头');
        proxyEl.value = library.getState().prefs.updateProxy || '';
        return;
      }
      library.updatePrefs({ updateProxy: val });
    };
  }

  function maybeAutoCheck() {
    if (autoChecked || !platform.mobile) return;
    autoChecked = true;
    const p = library.getState().prefs;
    if (p.autoCheckUpdate === false) return;
    let last = 0;
    try { last = Number(localStorage.getItem(LAST_CHECK_KEY)) || 0; } catch {}
    if (Date.now() - last < CHECK_INTERVAL_MS) return;
    setTimeout(() => check(true), 4000);
  }

  return Object.freeze({ init, check, download, cancel, install, syncPrefs, maybeAutoCheck });
})();

if (typeof module !== 'undefined') module.exports = updater;
