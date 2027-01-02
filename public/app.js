(function () {
  'use strict';

  const VIEW_TITLES = {
    overview: 'Overview & Menu',
    users: 'Users & Payments',
    connect: 'Connect Device',
    pinger: 'Live Keep-Alive',
    protection: 'Group Protection',
    ai: 'Tanza-AI Studio',
    settings: 'Owner Settings',
  };

  const DEFAULT_PAYLOADS = {
    text: { prompt: 'Habari, nieleze faida 3 za kutumia Tanza-MD WhatsApp bot.' },
    'text-to-voice': { text: 'Karibu kwenye Tanza-MD na Tanza-AI.', language: 'sw-TZ', voice: 'Kore' },
    powerful: { prompt: 'Andaa mpango wa siku 30 wa kuendesha group kubwa la biashara WhatsApp.' },
    chat: {
      model: 'tanza-ai-powerful',
      messages: [
        { role: 'system', content: 'You are Tanza-MD, a helpful Swahili business assistant.' },
        { role: 'user', content: 'Niambie fursa 3 za teknolojia Tanzania.' },
      ],
    },
    images: { prompt: 'Mount Kilimanjaro at sunrise with clean minimal geometry', size: '1024x1024' },
    transcriptions: { audio_base64: '', mime_type: 'audio/mp3', language: 'sw' },
    embeddings: { model: 'tanza-embedding', input: 'Tanza-MD ni bot ya WhatsApp yenye akili bandia.' },
    code: { prompt: 'Create a REST webhook verifier for M-Pesa callbacks', language: 'typescript' },
    translate: { text: 'Karibu Tanzania, nchi yenye amani na ubunifu.', from: 'sw', to: 'en' },
    shield: {
      target_url: '/api/login',
      client_ip: '203.0.113.45',
      user_agent: 'sqlmap/1.7',
      payload: "username=admin' OR '1'='1 --",
      auto_block: false,
    },
    'shield-terminal': null,
  };

  // Owner session Bearer token kept strictly in JS memory; HttpOnly cookie persists session across reloads
  let authToken = '';
  let isAuthenticated = false;
  let authNeedsSetup = false;
  let firebaseUser = null;
  let firebaseSynced = false;
  let selectedEndpointId = 'text';
  let endpointsCatalog = [];
  let activeView = 'overview';

  function fb() {
    return window.TanzaFirebase || null;
  }

  function updateFirebaseUi() {
    const syncEl = $('firebase-sync-state');
    const googleBtn = $('btn-google-signin');
    if (!syncEl || !googleBtn) return;

    if (firebaseUser) {
      const label = firebaseUser.email || 'Google Admin';
      syncEl.textContent = firebaseSynced ? `Firebase synced · ${label}` : `Firebase · ${label}`;
      googleBtn.classList.add('hidden');
    } else {
      syncEl.textContent = 'Firebase ready';
      googleBtn.classList.remove('hidden');
    }

    const dbModeEl = $('overview-db-mode');
    if (dbModeEl && firebaseSynced) {
      dbModeEl.textContent = 'Firebase Firestore synced';
    }
  }

  async function safeSyncSnapshot(silent = true) {
    const client = fb();
    if (!client || !client.isAdminUser()) return false;
    if (!isAuthenticated && !authToken) return false;
    try {
      const { data } = await apiFetch('/api/firebase/snapshot');
      if (!data.ok) return false;
      await client.syncAllNow(data);
      firebaseSynced = true;
      updateFirebaseUi();
      if ($('settings-sync-meta')) {
        $('settings-sync-meta').textContent = `Synced to Firebase (${formatTime(new Date().toISOString())})`;
      }
      if (!silent) {
        showToast('Vipengele vyote na admin code vimehifadhiwa kwenye Firebase.', 'success');
      }
      return true;
    } catch (err) {
      if (!silent) {
        showToast(err?.message || 'Imeshindwa kusync na Firebase.', 'error');
      }
      return false;
    }
  }

  async function hydrateFromFirebaseAndLogin() {
    const client = fb();
    if (!client || !client.isAdminUser()) return false;
    try {
      const idToken = await client.getIdToken();
      if (!idToken) return false;
      const remoteData = await client.loadAllFromFirestore();
      const res = await fetch('/api/firebase/hydrate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'Tanza-MD',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          passcodeHash: remoteData.passcodeHash || '',
          settings: remoteData.settings || null,
          botSessions: remoteData.botSessions || [],
          pingTargets: remoteData.pingTargets || [],
          bannedUsers: remoteData.bannedUsers || [],
        }),
      });
      const data = await res.json();
      if (data.ok && data.token) {
        authToken = data.token;
        isAuthenticated = true;
        firebaseSynced = true;
        await refreshAuthStatus();
        await loadOverview();
        await loadUsersAndPayments();
        await loadOwnerSettings();
        if (activeView === 'pinger') await loadPinger();
        if (activeView === 'protection') await loadProtection();
        if (activeView === 'ai') await loadTanzaAi();
        if (activeView === 'connect') await loadWhatsAppStatus();
        updateFirebaseUi();
        return true;
      }
    } catch (err) {
      console.warn('Firebase hydrate failed:', err);
    }
    return false;
  }

  async function handleGoogleSignIn() {
    const client = fb();
    if (!client) {
      showToast('Firebase bado inapakia. Subiri sekunde chache.', 'info');
      return;
    }
    try {
      const user = await client.signInWithGoogle();
      firebaseUser = user;
      updateFirebaseUi();
      if (!client.isAdminUser()) {
        showToast('Akaunti hii sio admin wa Tanza-MD. Tumia akaunti ya mmiliki.', 'error');
        return;
      }
      const hydrated = await hydrateFromFirebaseAndLogin();
      if (hydrated) {
        await safeSyncSnapshot(true);
        closeAuthPanel();
        showToast('Umeingia na Firebase Google Admin na data zote zimesync.', 'success');
      }
    } catch (err) {
      showToast(err?.message || 'Imeshindwa kuingia na Google.', 'error');
    }
  }

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(message, type = 'info') {
    const el = $('toast');
    el.textContent = message;
    el.className = `toast ${type}`;
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.add('hidden'), 4500);
  }

  async function apiFetch(path, options = {}) {
    const headers = Object.assign({ 'X-Requested-With': 'Tanza-MD' }, options.headers || {});
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    const res = await fetch(
      path,
      Object.assign({ credentials: 'same-origin' }, options, { headers })
    );
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = { ok: false, error: `HTTP ${res.status}` };
    }
    if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/setup') {
      isAuthenticated = false;
      authToken = '';
      refreshAuthStatus().catch(() => {});
    }
    return { status: res.status, data };
  }

  function ensureOwnerAuth(actionHint) {
    if (isAuthenticated || authToken) return true;
    openAuthPanel(actionHint);
    return false;
  }

  function openAuthPanel(hint) {
    const panel = $('auth-panel');
    $('auth-panel-title').textContent = authNeedsSetup
      ? 'Set Up Owner Passcode (First Run)'
      : 'Owner Sign In';
    $('auth-panel-desc').textContent = authNeedsSetup
      ? 'Weka passcode yako ya mmiliki (angalau herufi 6) kulinda mipangilio ya Tanza-MD. Unaweza pia kuweka ADMIN_PASSCODE kwenye Secrets.'
      : hint || 'Ingia na owner passcode ili kufanya mabadiliko.';
    $('auth-submit-btn').textContent = authNeedsSetup ? 'Create Passcode' : 'Sign In';
    panel.classList.remove('hidden');
    $('auth-passcode').focus();
  }

  function closeAuthPanel() {
    $('auth-panel').classList.add('hidden');
    $('auth-passcode').value = '';
  }

  function switchView(viewId) {
    if (!VIEW_TITLES[viewId]) return;
    activeView = viewId;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewId);
    });
    $(`view-${viewId}`).classList.add('active');
    $('view-title').textContent = VIEW_TITLES[viewId];
    $('sidebar').classList.remove('open');
    window.location.hash = viewId;

    if (viewId === 'users' && isAuthenticated) loadUsersAndPayments();
    if (viewId === 'connect' && isAuthenticated) loadWhatsAppStatus();
    if (viewId === 'pinger' && isAuthenticated) loadPinger();
    if (viewId === 'protection' && isAuthenticated) loadProtection();
    if (viewId === 'ai' && isAuthenticated) loadTanzaAi();
    if (viewId === 'settings' && isAuthenticated) loadOwnerSettings();
  }

  function formatTime(iso) {
    if (!iso) return '--:--';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '--:--';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function makeCell(text, className) {
    const td = document.createElement('td');
    td.textContent = text;
    if (className) td.className = className;
    return td;
  }

  function updateGateVisibility(signedIn) {
    const gate = $('admin-gate');
    const shell = $('app-shell');
    if (gate) gate.classList.toggle('hidden', signedIn);
    if (shell) shell.classList.toggle('hidden', !signedIn);
    if (!signedIn) {
      const sub = $('gate-subtitle');
      const btn = $('gate-submit-btn');
      if (sub) {
        sub.textContent = authNeedsSetup
          ? 'Tengeneza Admin Code (angalau herufi 6)'
          : 'Weka code kuingia';
      }
      if (btn) btn.textContent = authNeedsSetup ? 'Hifadhi & Ingia' : 'Ingia';
      const input = $('gate-passcode');
      if (input) setTimeout(() => input.focus(), 50);
    }
  }

  async function refreshAuthStatus() {
    const { data } = await apiFetch('/api/auth/status');
    authNeedsSetup = Boolean(data.needsSetup);
    isAuthenticated = Boolean(data.authenticated || authToken);
    const signedIn = isAuthenticated;

    updateGateVisibility(signedIn);

    $('sidebar-auth-state').textContent = signedIn
      ? 'Owner authenticated'
      : authNeedsSetup
      ? 'Setup owner passcode'
      : 'Read-only mode';
    $('btn-open-auth').classList.toggle('hidden', signedIn);
    $('btn-open-auth').textContent = authNeedsSetup ? 'Set Owner Passcode' : 'Owner Sign In';
    $('btn-logout').classList.toggle('hidden', !signedIn);
  }

  async function loadUsersAndPayments() {
    if (!isAuthenticated) return;
    const { data } = await apiFetch('/api/admin/users-and-payments');
    if (!data?.ok) return;

    const s = data.sessions || {};
    const p = data.payments || {};
    const rev = p.revenueByCurrency || {};
    const tzs = Number(rev.TZS) || 0;
    const ugx = Number(rev.UGX) || 0;

    if ($('kpi-connected-users')) $('kpi-connected-users').textContent = String(s.totalRegistered || 0);
    if ($('kpi-connected-sub')) $('kpi-connected-sub').textContent = `${s.activeOnline || 0} live sasa · Paired/Scan`;
    if ($('kpi-paid-users')) $('kpi-paid-users').textContent = String(p.uniquePaidUsers || 0);
    if ($('kpi-revenue-sub')) $('kpi-revenue-sub').textContent = `TSh ${tzs.toLocaleString()} · ${p.completedOrders || 0} orders`;

    if ($('up-total-bots')) $('up-total-bots').textContent = String(s.totalRegistered || 0);
    if ($('up-online-bots')) $('up-online-bots').textContent = `${s.activeOnline || 0} live sasa`;
    if ($('up-paid-users')) $('up-paid-users').textContent = String(p.uniquePaidUsers || 0);
    if ($('up-completed-orders')) $('up-completed-orders').textContent = `${p.completedOrders || 0} miamala imekamilika`;
    if ($('up-rev-tzs')) $('up-rev-tzs').textContent = `TSh ${tzs.toLocaleString()}`;
    if ($('up-rev-ugx')) $('up-rev-ugx').textContent = `UGX ${ugx.toLocaleString()}`;
    if ($('up-coins-sold')) $('up-coins-sold').textContent = String(p.totalCoinsSold || 0);
    if ($('up-pending-orders')) $('up-pending-orders').textContent = `${p.pendingOrders || 0} pending · ${p.failedOrders || 0} failed`;

    const sessionsBody = $('users-sessions-body');
    if (sessionsBody) {
      clearEl(sessionsBody);
      const list = Array.isArray(s.list) ? s.list : [];
      if (list.length === 0) {
        const tr = document.createElement('tr');
        const td = makeCell('Bado hakuna watumiaji waliounganisha.', 'empty-cell');
        td.colSpan = 6;
        tr.appendChild(td);
        sessionsBody.appendChild(tr);
      } else {
        for (const item of list) {
          const tr = document.createElement('tr');
          tr.appendChild(makeCell(item.phone || '-', 'mono'));
          tr.appendChild(makeCell(item.name || 'Tanza-MD'));
          tr.appendChild(makeCell(item.method === 'qr' ? 'QR Scan' : item.isPrimary ? 'Primary' : 'Pairing Code'));
          tr.appendChild(makeCell(item.connected ? 'Live' : item.status || 'Offline', item.connected ? 'text-ok' : ''));
          tr.appendChild(makeCell(item.connectedAt ? formatTime(item.connectedAt) : '--:--', 'mono'));
          const actionTd = document.createElement('td');
          if (!item.isPrimary && item.sessionId) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-ghost btn-xs';
            btn.textContent = 'Ondoa';
            btn.addEventListener('click', async () => {
              const res = await apiFetch(`/api/admin/sessions/${encodeURIComponent(item.sessionId)}`, {
                method: 'DELETE',
              });
              if (res.data?.ok) {
                showToast('Bot imeondolewa.', 'info');
                loadUsersAndPayments();
              } else {
                showToast(res.data?.error || 'Imeshindwa kuondoa.', 'error');
              }
            });
            actionTd.appendChild(btn);
          } else {
            actionTd.textContent = 'Mmiliki';
          }
          tr.appendChild(actionTd);
          sessionsBody.appendChild(tr);
        }
      }
    }

    const payBody = $('users-payments-body');
    if (payBody) {
      clearEl(payBody);
      const orders = Array.isArray(p.recentOrders) ? p.recentOrders : [];
      if (orders.length === 0) {
        const tr = document.createElement('tr');
        const td = makeCell('Bado hakuna malipo yaliyofanyika.', 'empty-cell');
        td.colSpan = 5;
        tr.appendChild(td);
        payBody.appendChild(tr);
      } else {
        for (const o of orders) {
          const tr = document.createElement('tr');
          tr.appendChild(makeCell(o.phone || '-', 'mono'));
          tr.appendChild(makeCell(`${o.currency || 'TZS'} ${Number(o.amount || 0).toLocaleString()}`, 'mono'));
          tr.appendChild(makeCell(String(o.coins || 0), 'mono'));
          tr.appendChild(makeCell(o.status || 'pending'));
          tr.appendChild(makeCell(o.createdAt ? new Date(o.createdAt).toLocaleString() : '--', 'mono'));
          payBody.appendChild(tr);
        }
      }
    }
  }

  function makeSvgIcon(type, size = 15) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', type === 'check' ? '2.6' : '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    if (type === 'check') {
      const poly = document.createElementNS(ns, 'polyline');
      poly.setAttribute('points', '20 6 9 17 4 12');
      svg.appendChild(poly);
    } else {
      svg.setAttribute('class', 'icon-lock');
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', '4');
      rect.setAttribute('y', '11');
      rect.setAttribute('width', '16');
      rect.setAttribute('height', '10');
      rect.setAttribute('rx', '2');
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', 'M8 11V7a4 4 0 0 1 8 0v4');
      svg.appendChild(rect);
      svg.appendChild(path);
    }
    return svg;
  }

  function formatConnectionLabel(status) {
    switch (status) {
      case 'open':
        return 'Connected';
      case 'completing_link':
        return 'Completing link...';
      case 'connecting':
        return 'Connecting...';
      case 'reconnecting':
        return 'Reconnecting...';
      case 'starting':
        return 'Starting...';
      case 'close':
        return 'Disconnected';
      case 'error':
        return 'Connection error';
      default:
        return status || 'Waiting';
    }
  }

  function setLockedBadge(el, label, iconSize = 15) {
    clearEl(el);
    const wrap = document.createElement('span');
    wrap.className = 'conn-inline-badge';
    wrap.appendChild(makeSvgIcon('check', iconSize));
    wrap.appendChild(makeSvgIcon('lock', Math.max(12, iconSize - 1)));
    const text = document.createElement('span');
    text.textContent = label;
    wrap.appendChild(text);
    el.appendChild(wrap);
  }

  async function loadOverview() {
    const { data } = await apiFetch('/api/overview');
    if (!data.ok) return;

    const bot = data.bot;
    const counts = data.counts;
    const pinger = data.pinger;

    const kpiWa = $('kpi-wa-status');
    if (bot.connected && bot.sessionLocked) {
      setLockedBadge(kpiWa, 'Connected', 18);
      $('kpi-wa-sub').textContent = bot.user
        ? `Locked · ${bot.user.name} · ${bot.user.phone}`
        : 'Session verified & locked';
    } else {
      kpiWa.textContent = formatConnectionLabel(bot.connectionStatus);
      $('kpi-wa-sub').textContent = 'Not linked — scan QR or pair code';
    }

    $('kpi-mode').textContent = bot.mode === 'public' ? 'Public' : 'Private';
    $('kpi-mode-sub').textContent =
      bot.mode === 'public' ? 'All users can run commands' : 'Owner-only commands';

    $('kpi-pings').textContent = String(pinger.totalPings || 0);
    $('kpi-latency').textContent = `Avg latency: ${pinger.averageLatencyMs || 0} ms`;

    $('kpi-apologies').textContent = String(counts.pendingApologies || 0);
    $('kpi-banned').textContent = `${counts.bannedUsers || 0} banned · ${counts.lockedGroups || 0} locked groups`;

    $('mode-btn-private').classList.toggle('active', bot.mode !== 'public');
    $('mode-btn-public').classList.toggle('active', bot.mode === 'public');

    $('ov-guard-state').textContent = bot.antiKickEnabled ? 'Active' : 'Paused';
    $('ov-guard-state').className = `state-text ${bot.antiKickEnabled ? 'ok' : 'warn'}`;

    $('ov-ai-state').textContent = data.tanzaAi.configured
      ? `Configured (${data.tanzaAi.source})`
      : 'Key required';
    $('ov-ai-state').className = `state-text ${data.tanzaAi.configured ? 'ok' : 'warn'}`;

    const resolvedConnectUrl = bot.connectUrl || `${window.location.origin}/connect`;
    $('ov-deploy-url').textContent = resolvedConnectUrl;
    $('ov-deploy-url').dataset.url = resolvedConnectUrl;
    $('ov-prefix').textContent = bot.prefix || '.';
    $('overview-db-mode').textContent = firebaseSynced
      ? 'Firebase Firestore synced'
      : bot.dbMode === 'mongodb'
      ? 'MongoDB connected'
      : 'In-memory store';
  }

  async function loadWhatsAppStatus() {
    const { data } = await apiFetch('/api/whatsapp/status');
    if (!data.ok) return;

    const connStatusEl = $('wa-conn-status');
    const isVerifiedLocked = Boolean(data.connected && data.sessionLocked);

    if (isVerifiedLocked) {
      setLockedBadge(
        connStatusEl,
        data.user?.phone ? `Connected · ${data.user.phone}` : 'Connected & Locked',
        14
      );
    } else {
      connStatusEl.textContent = formatConnectionLabel(data.connectionStatus);
    }

    const qrImg = $('qr-image');
    const qrLocked = $('qr-locked-panel');
    const qrEmpty = $('qr-empty');
    if (isVerifiedLocked) {
      qrImg.classList.add('hidden');
      qrEmpty.classList.add('hidden');
      qrLocked.classList.remove('hidden');
      $('qr-locked-desc').textContent = `Imeunganishwa kama ${data.browserLabel || 'Google Chrome (Ubuntu)'}${data.user?.phone ? ` · ${data.user.phone}` : ''}.`;
      $('qr-locked-meta').textContent = `Verified live · ${formatTime(data.verifiedAt)}`;
      $('btn-wa-logout').classList.remove('hidden');
      $('pair-result').classList.add('hidden');
    } else if (data.connectionStatus === 'completing_link') {
      qrImg.classList.add('hidden');
      qrLocked.classList.add('hidden');
      qrEmpty.classList.remove('hidden');
      $('qr-empty-title').textContent = 'Completing Browser Link';
      $('qr-empty-desc').textContent = 'WhatsApp imepokea uthibitisho. Inakamilisha muunganisho halisi...';
      $('btn-wa-logout').classList.add('hidden');
    } else if (data.qrDataUrl) {
      qrImg.src = data.qrDataUrl;
      qrImg.classList.remove('hidden');
      qrLocked.classList.add('hidden');
      qrEmpty.classList.add('hidden');
      $('btn-wa-logout').classList.add('hidden');
    } else {
      qrImg.classList.add('hidden');
      qrLocked.classList.add('hidden');
      qrEmpty.classList.remove('hidden');
      $('qr-empty-title').textContent =
        data.connectionStatus === 'reconnecting' ? 'Reconnecting...' : 'Waiting for QR / Pairing';
      $('qr-empty-desc').textContent =
        'Subiri sekunde chache QR ionekane, kisha scan au tumia Pairing Code upande wa kushoto.';
      $('btn-wa-logout').classList.add('hidden');
    }

    if (!isVerifiedLocked && data.pairingCode) {
      $('pair-code-value').textContent = data.pairingCode;
      $('pair-result').classList.remove('hidden');
    }

    const liveMeta = $('wa-live-meta');
    if (liveMeta) {
      liveMeta.textContent = `Live check: ${formatTime(data.verifiedAt)}`;
    }

    const errEl = $('wa-error-text');
    if (data.lastError && !isVerifiedLocked) {
      errEl.textContent = data.lastError;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }

    const client = fb();
    if (client && client.isAdminUser() && activeView === 'connect') {
      client.saveDeviceStatus(data).catch(() => {});
    }
  }

  async function loadPinger() {
    const { data } = await apiFetch('/api/pinger');
    if (!data.ok) return;

    $('ping-total').textContent = String(data.totalPings || 0);
    $('ping-success').textContent = `${data.successCount || 0} successful`;
    $('ping-avg-ms').textContent = `${data.averageLatencyMs || 0} ms`;
    $('ping-uptime').textContent = formatUptime(data.uptimeSeconds);
    $('ping-next').textContent = formatTime(data.nextPingAt);
    $('ping-history-count').textContent = `${(data.history || []).length} logs`;

    const targetsBody = $('ping-targets-tbody');
    clearEl(targetsBody);
    const targets = data.targets || [];
    if (!targets.length) {
      const tr = document.createElement('tr');
      const td = makeCell('Hakuna deployed URL bado. Ongeza URL yako ya Vercel au Render hapo juu.', 'empty-desc');
      td.colSpan = 5;
      tr.appendChild(td);
      targetsBody.appendChild(tr);
    } else {
      for (const t of targets) {
        const tr = document.createElement('tr');
        tr.appendChild(makeCell(t.label || 'Target'));
        tr.appendChild(makeCell(t.url, 'mono truncate'));
        tr.appendChild(makeCell(t.lastStatus ? String(t.lastStatus) : 'Pending', 'num'));
        tr.appendChild(makeCell(t.lastLatencyMs != null ? `${t.lastLatencyMs} ms` : '—', 'num'));
        const actionTd = document.createElement('td');
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = 'Remove';
        delBtn.addEventListener('click', async () => {
          if (!ensureOwnerAuth()) return;
          const res = await apiFetch(`/api/pinger/targets/${encodeURIComponent(t.id)}`, {
            method: 'DELETE',
          });
          if (res.data.ok) {
            showToast('Ping target imeondolewa.', 'success');
            if (fb()?.isAdminUser()) {
              fb().deletePingTarget(t.id).catch(() => {});
            }
            loadPinger();
          } else {
            showToast(res.data.error || 'Imeshindwa kuondoa.', 'error');
          }
        });
        actionTd.appendChild(delBtn);
        tr.appendChild(actionTd);
        targetsBody.appendChild(tr);
      }
    }

    const histBody = $('ping-history-tbody');
    clearEl(histBody);
    const history = (data.history || []).slice(0, 20);
    for (const h of history) {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(formatTime(h.checkedAt), 'tabular'));
      tr.appendChild(makeCell(h.label || h.url));
      const resTd = makeCell(h.ok ? 'OK' : h.error || 'Failed', h.ok ? 'state-text ok' : 'state-text bad');
      tr.appendChild(resTd);
      tr.appendChild(makeCell(String(h.statusCode || 0), 'num'));
      tr.appendChild(makeCell(`${h.latencyMs || 0} ms`, 'num'));
      histBody.appendChild(tr);
    }
  }

  async function loadProtection() {
    const { data } = await apiFetch('/api/protection');
    if (!data.ok) return;

    const groups = data.groups || [];
    const suspendedRows = [];
    for (const g of groups) {
      for (const a of g.suspendedAdmins || []) {
        if (!a.restored) {
          suspendedRows.push({ groupJid: g.id, groupName: g.subject, ...a });
        }
      }
    }
    $('suspended-count').textContent = `${suspendedRows.length} pending`;

    const suspBody = $('suspended-tbody');
    clearEl(suspBody);
    if (!suspendedRows.length) {
      const tr = document.createElement('tr');
      const td = makeCell('Hakuna admin aliyesimamishwa sasa hivi.', 'empty-desc');
      td.colSpan = 4;
      tr.appendChild(td);
      suspBody.appendChild(tr);
    } else {
      for (const row of suspendedRows) {
        const tr = document.createElement('tr');
        tr.appendChild(makeCell(`${row.phone} · ${row.groupName}`));
        tr.appendChild(makeCell(row.role === 'offender' ? 'Attempted Kick' : 'Lockdown'));
        tr.appendChild(makeCell(row.apologized ? row.apologyText : 'No apology yet'));
        const actionTd = document.createElement('td');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-primary btn-sm';
        btn.textContent = 'Approve';
        btn.addEventListener('click', async () => {
          if (!ensureOwnerAuth()) return;
          const res = await apiFetch('/api/protection/approve', {
            method: 'POST',
            body: JSON.stringify({ groupJid: row.groupJid, phone: row.phone }),
          });
          if (res.data.ok) {
            showToast(`Msamaha umeidhinishwa kwa ${row.phone}.`, 'success');
            safeSyncSnapshot(true);
            loadProtection();
            loadOverview();
          } else {
            showToast(res.data.error || 'Imeshindwa kuidhinisha.', 'error');
          }
        });
        actionTd.appendChild(btn);
        tr.appendChild(actionTd);
        suspBody.appendChild(tr);
      }
    }

    const bannedUsers = data.bannedUsers || [];
    $('banned-count').textContent = `${bannedUsers.length} banned`;
    const bannedBody = $('banned-tbody');
    clearEl(bannedBody);
    if (!bannedUsers.length) {
      const tr = document.createElement('tr');
      const td = makeCell('Hakuna akaunti iliyofungiwa.', 'empty-desc');
      td.colSpan = 3;
      tr.appendChild(td);
      bannedBody.appendChild(tr);
    } else {
      for (const u of bannedUsers) {
        const tr = document.createElement('tr');
        tr.appendChild(makeCell(u.phone, 'mono'));
        tr.appendChild(makeCell(u.banReason));
        const actionTd = document.createElement('td');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondary btn-sm';
        btn.textContent = 'Unban';
        btn.addEventListener('click', async () => {
          if (!ensureOwnerAuth()) return;
          const res = await apiFetch('/api/protection/unban', {
            method: 'POST',
            body: JSON.stringify({ phone: u.phone }),
          });
          if (res.data.ok) {
            showToast(`Akaunti ya ${u.phone} imefunguliwa.`, 'success');
            if (fb()?.isAdminUser()) {
              fb().deleteBannedUser(u.phone).catch(() => {});
            }
            loadProtection();
            loadOverview();
          } else {
            showToast(res.data.error || 'Imeshindwa kufungua.', 'error');
          }
        });
        actionTd.appendChild(btn);
        tr.appendChild(actionTd);
        bannedBody.appendChild(tr);
      }
    }

    if (isAuthenticated) {
      loadOwnerSettings();
    }
  }

  function renderEndpointsList() {
    const list = $('endpoint-list');
    clearEl(list);
    for (const ep of endpointsCatalog) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `endpoint-row ${ep.id === selectedEndpointId ? 'active' : ''}`;

      const left = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'ep-title';
      title.textContent = `${ep.number}. ${ep.name}`;
      const sub = document.createElement('div');
      sub.className = 'ep-meta';
      sub.textContent = `${ep.method} ${ep.path}`;
      left.appendChild(title);
      left.appendChild(sub);

      const right = document.createElement('div');
      right.className = 'ep-meta';
      right.textContent = ep.coins === 0 ? 'Free' : `${ep.coins} coin${ep.coins > 1 ? 's' : ''}`;

      btn.appendChild(left);
      btn.appendChild(right);
      btn.addEventListener('click', () => {
        selectedEndpointId = ep.id;
        $('tester-title').textContent = `${ep.number}. ${ep.name}`;
        $('tester-path').textContent = `${ep.method} ${ep.path}`;
        const defaultBody = DEFAULT_PAYLOADS[ep.id];
        $('ai-tester-payload').value = defaultBody ? JSON.stringify(defaultBody, null, 2) : '{}';
        renderEndpointsList();
      });
      list.appendChild(btn);
    }
  }

  async function loadTanzaAi() {
    const { data } = await apiFetch('/api/tanza-ai/endpoints');
    if (!data.ok) return;
    endpointsCatalog = data.endpoints || [];
    $('ai-key-status').textContent = data.keyStatus?.configured
      ? `API key ready (${data.keyStatus.source})`
      : 'API key missing';
    $('ai-key-status').className = `meta-inline ${data.keyStatus?.configured ? 'state-text ok' : 'state-text warn'}`;

    if (!$('ai-tester-payload').value.trim()) {
      $('ai-tester-payload').value = JSON.stringify(DEFAULT_PAYLOADS.text, null, 2);
    }
    renderEndpointsList();
    if (isAuthenticated) loadOwnerSettings();
  }

  async function loadOwnerSettings() {
    if (!isAuthenticated && !authToken) return;
    const { data } = await apiFetch('/api/settings');
    if (!data.ok || !data.settings) return;
    const s = data.settings;

    $('set-owner').value = s.ownerNumber || '';
    $('set-prefix').value = s.prefix || '.';
    $('set-mode').value = s.mode || 'private';
    $('set-ping-interval').value = Math.round((s.pingIntervalMs || 180000) / 1000);
    $('set-deploy-url').value = s.deployedUrl || '';
    $('set-status-reply').value = s.statusreply || '';
    $('set-statusview').checked = Boolean(s.statusview);
    if ($('set-statusreact')) $('set-statusreact').checked = s.statusreact !== false;
    if ($('set-antiban')) $('set-antiban').checked = s.antiBanEnabled !== false;
    if ($('set-autotyping')) $('set-autotyping').checked = s.autoTyping !== false;
    $('set-statuscomment').checked = Boolean(s.statuscomment);
    $('set-react').checked = Boolean(s.react);
    if ($('set-official-group-invite')) {
      $('set-official-group-invite').value = s.officialGroupInvite || 'https://chat.whatsapp.com/DF7gDUIshcFHwSSnQBsclP';
    }
    if ($('set-official-group-jid')) {
      $('set-official-group-jid').value = s.officialGroupJid || '';
    }
    if ($('set-welcome-text')) {
      $('set-welcome-text').value = s.welcomeText || '';
    }
    if ($('set-auto-join-official')) {
      $('set-auto-join-official').checked = s.autoJoinOfficialGroup !== false;
    }
    if ($('set-auto-react-official')) {
      $('set-auto-react-official').checked = s.autoReactOfficialGroup !== false;
    }
    if ($('set-official-channel-url')) {
      $('set-official-channel-url').value = s.officialChannelUrl || 'https://whatsapp.com/channel/0029VbEYIncBVJl2RNSQ233d';
    }
    if ($('set-official-channel-jid')) {
      $('set-official-channel-jid').value = s.officialChannelJid || '';
    }
    if ($('set-auto-follow-channel')) {
      $('set-auto-follow-channel').checked = s.autoFollowOfficialChannel !== false;
    }
    if ($('set-auto-react-channel')) {
      $('set-auto-react-channel').checked = s.autoReactOfficialChannel !== false;
    }
    if ($('set-welcome-enabled')) {
      $('set-welcome-enabled').checked = s.welcomeEnabled !== false;
    }
    if ($('set-auto-voice-reply')) {
      $('set-auto-voice-reply').checked = Boolean(s.autoVoiceReply);
    }
    if ($('set-public-pairing')) {
      $('set-public-pairing').checked = s.publicPairingEnabled !== false;
    }

    $('chk-antikick').checked = Boolean(s.antiKickEnabled);
    $('chk-autorejoin').checked = Boolean(s.autoRejoinEnabled);
    $('chk-lockdown').checked = Boolean(s.antiRogueAdminEnabled);
    $('chk-moderation').checked = Boolean(s.ruleModerationEnabled);
    $('chk-blocklinks').checked = Boolean(s.blockLinks);
    $('input-warning-limit').value = s.warningLimit || 2;
    $('input-banned-words').value = (s.bannedWords || []).join(', ');

    $('chk-ai-private').checked = Boolean(s.autoAiPrivate);
    $('chk-ai-group').checked = Boolean(s.autoAiGroup);
  }

  async function updateSettings(payload, successMsg) {
    if (!ensureOwnerAuth()) return;
    const { data } = await apiFetch('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    if (data.ok) {
      showToast(successMsg || 'Mipangilio imehifadhiwa.', 'success');
      if (fb()?.isAdminUser() && data.settings) {
        fb().saveBotSettings(data.settings).then(() => {
          firebaseSynced = true;
          updateFirebaseUi();
        }).catch(() => {});
      }
      await loadOverview();
      if (activeView === 'ai') await loadTanzaAi();
      if (activeView === 'pinger') await loadPinger();
    } else {
      showToast(data.error || 'Imeshindwa kuhifadhi mipangilio.', 'error');
    }
  }

  function wireEvents() {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.querySelectorAll('[data-jump]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.jump));
    });

    $('btn-top-connect').addEventListener('click', () => switchView('connect'));
    $('mobile-menu-btn').addEventListener('click', () => $('sidebar').classList.toggle('open'));

    $('btn-google-signin').addEventListener('click', handleGoogleSignIn);
    $('btn-panel-google-signin').addEventListener('click', handleGoogleSignIn);
    $('btn-firebase-sync').addEventListener('click', async () => {
      if (!fb()?.isAdminUser()) {
        await handleGoogleSignIn();
        return;
      }
      if (!ensureOwnerAuth()) return;
      const btn = $('btn-firebase-sync');
      btn.disabled = true;
      btn.textContent = 'Syncing...';
      try {
        await safeSyncSnapshot(false);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Sync All to Firebase';
      }
    });

    $('btn-open-auth').addEventListener('click', () => openAuthPanel());
    $('btn-close-auth').addEventListener('click', closeAuthPanel);

    $('gate-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('gate-error');
      const btn = $('gate-submit-btn');
      const passcode = $('gate-passcode').value;
      if (errEl) {
        errEl.classList.add('hidden');
        errEl.textContent = '';
      }
      if (btn) btn.disabled = true;
      try {
        const endpoint = authNeedsSetup ? '/api/auth/setup' : '/api/auth/login';
        const { data } = await apiFetch(endpoint, {
          method: 'POST',
          body: JSON.stringify({ passcode }),
        });
        if (!data.ok || !data.token) {
          if (errEl) {
            errEl.textContent = data.error || 'Code sio sahihi.';
            errEl.classList.remove('hidden');
          }
          return;
        }
        authToken = data.token;
        isAuthenticated = true;
        $('gate-passcode').value = '';
        await refreshAuthStatus();
        await Promise.all([
          loadOverview(),
          loadUsersAndPayments(),
          loadTanzaAi(),
          loadOwnerSettings(),
        ]);
        if (fb()?.isAdminUser()) {
          await safeSyncSnapshot(true);
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('btn-refresh-users')?.addEventListener('click', loadUsersAndPayments);

    $('btn-logout').addEventListener('click', async () => {
      await apiFetch('/api/auth/logout', { method: 'POST' });
      if (fb()) {
        try { await fb().signOutGoogle(); } catch {}
      }
      authToken = '';
      isAuthenticated = false;
      firebaseUser = null;
      firebaseSynced = false;
      if ($('users-sessions-body')) clearEl($('users-sessions-body'));
      if ($('users-payments-body')) clearEl($('users-payments-body'));
      await refreshAuthStatus();
      updateFirebaseUi();
    });

    $('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const passcode = $('auth-passcode').value;
      const endpoint = authNeedsSetup ? '/api/auth/setup' : '/api/auth/login';
      const { data } = await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({ passcode }),
      });
      if (!data.ok || !data.token) {
        showToast(data.error || 'Passcode sio sahihi.', 'error');
        return;
      }
      authToken = data.token;
      isAuthenticated = true;
      closeAuthPanel();
      await refreshAuthStatus();
      await Promise.all([loadOverview(), loadUsersAndPayments(), loadOwnerSettings()]);
      if (fb()?.isAdminUser()) {
        await safeSyncSnapshot(true);
      }
      showToast('Owner access imefunguliwa.', 'success');
    });

    // Quick Mode Segmented Control
    $('mode-btn-private').addEventListener('click', () =>
      updateSettings({ mode: 'private' }, 'Bot imewekwa PRIVATE MODE (Owner Only).')
    );
    $('mode-btn-public').addEventListener('click', () =>
      updateSettings({ mode: 'public' }, 'Bot imewekwa PUBLIC MODE.')
    );

    // Menu Image fallback
    const menuImg = $('menu-banner-img');
    menuImg.addEventListener('error', () => {
      menuImg.classList.add('hidden');
      $('menu-image-fallback').classList.remove('hidden');
    });

    // Pair Form
    $('pair-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ensureOwnerAuth('Ingia kama mmiliki kupata pairing code ya WhatsApp.')) return;
      const phoneNumber = $('pair-phone').value.trim();
      const btn = $('btn-request-pair');
      btn.disabled = true;
      btn.textContent = 'Generating...';
      try {
        const { data } = await apiFetch('/api/whatsapp/pair', {
          method: 'POST',
          body: JSON.stringify({ phoneNumber }),
        });
        if (data.ok && data.pairingCode) {
          $('pair-code-value').textContent = data.pairingCode;
          $('pair-result').classList.remove('hidden');
          showToast('Pairing code imetengenezwa.', 'success');
        } else {
          showToast(data.error || 'Imeshindwa kutengeneza pairing code.', 'error');
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Get Pairing Code';
      }
    });

    $('btn-copy-pair').addEventListener('click', async () => {
      const code = $('pair-code-value').textContent.trim();
      try {
        await navigator.clipboard.writeText(code);
        showToast('Pairing code imenakiliwa.', 'success');
      } catch {
        showToast('Nakili code kwa mkono.', 'info');
      }
    });

    $('btn-refresh-qr').addEventListener('click', loadWhatsAppStatus);

    $('btn-send-test-menu')?.addEventListener('click', async () => {
      if (!ensureOwnerAuth('Ingia kama mmiliki kutuma test .menu.')) return;
      const btn = $('btn-send-test-menu');
      btn.disabled = true;
      btn.textContent = 'Sending...';
      try {
        const { data } = await apiFetch('/api/whatsapp/test-menu', { method: 'POST' });
        showToast(
          data.ok ? data.message || 'Test .menu imetumwa!' : data.error || 'Imeshindwa kutuma.',
          data.ok ? 'success' : 'error'
        );
      } finally {
        btn.disabled = false;
        btn.textContent = 'Send Test .menu';
      }
    });

    $('btn-reset-session').addEventListener('click', async () => {
      if (!ensureOwnerAuth()) return;
      const { data } = await apiFetch('/api/whatsapp/reset', { method: 'POST' });
      if (data.ok) {
        $('pair-result').classList.add('hidden');
        showToast('Session imefutwa. Inatengeneza QR mpya...', 'success');
        setTimeout(loadWhatsAppStatus, 3500);
      } else {
        showToast(data.error || 'Imeshindwa kureset session.', 'error');
      }
    });

    $('btn-wa-logout').addEventListener('click', async () => {
      if (!ensureOwnerAuth()) return;
      const { data } = await apiFetch('/api/whatsapp/logout', { method: 'POST' });
      showToast(data.ok ? 'Bot imetoka WhatsApp.' : data.error, data.ok ? 'success' : 'error');
      loadWhatsAppStatus();
    });

    // Keep-Alive Pinger
    $('ping-target-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ensureOwnerAuth()) return;
      const label = $('ping-label').value.trim();
      const url = $('ping-url').value.trim();
      const { data } = await apiFetch('/api/pinger/targets', {
        method: 'POST',
        body: JSON.stringify({ label, url }),
      });
      if (data.ok) {
        $('ping-label').value = '';
        $('ping-url').value = '';
        if (fb()?.isAdminUser() && data.target) {
          fb().savePingTarget(data.target).catch(() => {});
        }
        showToast('URL imeongezwa kwenye keep-alive pinger.', 'success');
        loadPinger();
      } else {
        showToast(data.error || 'URL sio sahihi.', 'error');
      }
    });

    $('btn-ping-now').addEventListener('click', async () => {
      if (!ensureOwnerAuth()) return;
      const btn = $('btn-ping-now');
      btn.disabled = true;
      btn.textContent = 'Pinging...';
      try {
        const { data } = await apiFetch('/api/pinger/run', { method: 'POST' });
        if (data.ok) {
          if (fb()?.isAdminUser() && Array.isArray(data.results)) {
            for (const r of data.results.slice(0, 10)) {
              fb().savePingLog(r).catch(() => {});
            }
          }
          showToast('Ping cycle imekamilika.', 'success');
          loadPinger();
          loadOverview();
        } else {
          showToast(data.error || 'Ping imeshindwa.', 'error');
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Ping All Now';
      }
    });

    // Protection rules save & manual ban
    $('btn-save-protection').addEventListener('click', async () => {
      const bannedWords = $('input-banned-words')
        .value.split(',')
        .map((w) => w.trim())
        .filter(Boolean);
      await updateSettings(
        {
          antiKickEnabled: $('chk-antikick').checked,
          autoRejoinEnabled: $('chk-autorejoin').checked,
          antiRogueAdminEnabled: $('chk-lockdown').checked,
          ruleModerationEnabled: $('chk-moderation').checked,
          blockLinks: $('chk-blocklinks').checked,
          warningLimit: Number($('input-warning-limit').value) || 2,
          bannedWords,
        },
        'Sheria za ulinzi wa group zimehifadhiwa.'
      );
    });

    $('ban-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ensureOwnerAuth()) return;
      const phone = $('ban-phone').value.trim();
      const reason = $('ban-reason').value.trim();
      const { data } = await apiFetch('/api/protection/ban', {
        method: 'POST',
        body: JSON.stringify({ phone, reason }),
      });
      if (data.ok) {
        $('ban-phone').value = '';
        $('ban-reason').value = '';
        if (fb()?.isAdminUser()) {
          fb().saveBannedUser({ phone: data.phone, banReason: data.reason, banned: true }).catch(() => {});
        }
        showToast(`Akaunti ya ${data.phone} imefungiwa.`, 'success');
        loadProtection();
        loadOverview();
      } else {
        showToast(data.error || 'Imeshindwa kufunga akaunti.', 'error');
      }
    });

    // Tanza-AI Config & Tester
    $('ai-config-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        autoAiPrivate: $('chk-ai-private').checked,
        autoAiGroup: $('chk-ai-group').checked,
      };
      await updateSettings(payload, 'Mipangilio ya Tanza-AI imehifadhiwa.');
    });

    $('ai-tester-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ensureOwnerAuth('Ingia kama mmiliki kujaribu endpoints za Tanza-AI.')) return;
      let parsedPayload = {};
      try {
        const raw = $('ai-tester-payload').value.trim();
        parsedPayload = raw ? JSON.parse(raw) : {};
      } catch {
        showToast('JSON payload sio sahihi.', 'error');
        return;
      }
      const btn = $('btn-run-ai-test');
      btn.disabled = true;
      btn.textContent = 'Sending...';
      try {
        const { data } = await apiFetch('/api/tanza-ai/test', {
          method: 'POST',
          body: JSON.stringify({ endpointId: selectedEndpointId, payload: parsedPayload }),
        });
        $('ai-test-meta').textContent = `${data.status || ''} · ${data.latencyMs || 0} ms`;
        $('ai-tester-output').textContent = JSON.stringify(data.ok ? data.data : data, null, 2);
        if (fb()?.isAdminUser()) {
          const ep = endpointsCatalog.find((item) => item.id === selectedEndpointId);
          fb().saveAiStudioLog({
            endpointId: selectedEndpointId,
            method: ep?.method || 'POST',
            path: ep?.path || '/text',
            status: data.status || 0,
            latencyMs: data.latencyMs || 0,
            ok: Boolean(data.ok),
          }).catch(() => {});
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Send Request';
      }
    });

    // Copy Public Connect Link in Overview
    const copyConnectBtn = $('btn-copy-connect-url');
    if (copyConnectBtn) {
      copyConnectBtn.addEventListener('click', () => {
        const url = $('ov-deploy-url')?.dataset?.url || `${window.location.origin}/connect`;
        navigator.clipboard?.writeText(url).then(() => {
          showToast('Link ya kuunganisha watumiaji imenakiliwa.', 'success');
        }).catch(() => {
          showToast(url, 'info');
        });
      });
    }

    // Owner Settings Form
    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const intervalSec = Number($('set-ping-interval').value) || 180;
      await updateSettings(
        {
          ownerNumber: $('set-owner').value.trim(),
          prefix: $('set-prefix').value.trim() || '.',
          mode: $('set-mode').value,
          pingIntervalMs: Math.max(60, intervalSec) * 1000,
          deployedUrl: $('set-deploy-url').value.trim(),
          statusreply: $('set-status-reply').value.trim(),
          statusview: $('set-statusview').checked,
          statusreact: $('set-statusreact') ? $('set-statusreact').checked : true,
          antiBanEnabled: $('set-antiban') ? $('set-antiban').checked : true,
          autoTyping: $('set-autotyping') ? $('set-autotyping').checked : true,
          statuscomment: $('set-statuscomment').checked,
          react: $('set-react').checked,
          officialGroupJid: $('set-official-group-jid') ? $('set-official-group-jid').value.trim() : '',
          officialChannelJid: $('set-official-channel-jid') ? $('set-official-channel-jid').value.trim() : '',
          welcomeText: $('set-welcome-text') ? $('set-welcome-text').value.trim() : '',
          autoJoinOfficialGroup: $('set-auto-join-official') ? $('set-auto-join-official').checked : true,
          autoReactOfficialGroup: $('set-auto-react-official') ? $('set-auto-react-official').checked : true,
          autoFollowOfficialChannel: $('set-auto-follow-channel') ? $('set-auto-follow-channel').checked : true,
          autoReactOfficialChannel: $('set-auto-react-channel') ? $('set-auto-react-channel').checked : true,
          welcomeEnabled: $('set-welcome-enabled') ? $('set-welcome-enabled').checked : true,
          autoVoiceReply: $('set-auto-voice-reply') ? $('set-auto-voice-reply').checked : false,
          publicPairingEnabled: $('set-public-pairing') ? $('set-public-pairing').checked : true,
        },
        'Mipangilio ya Tanza-MD imehifadhiwa.'
      );
    });

    if ($('btn-sync-official-channel')) {
      $('btn-sync-official-channel').addEventListener('click', async () => {
        const btn = $('btn-sync-official-channel');
        const statusEl = $('official-channel-sync-status');
        const chJid = $('set-official-channel-jid') ? $('set-official-channel-jid').value.trim() : '';
        btn.disabled = true;
        btn.textContent = 'Inatambua & Kufollow...';
        if (statusEl) statusEl.textContent = '';
        try {
          const data = await api('/api/admin/channel/sync', {
            method: 'POST',
            body: JSON.stringify({ channelJid: chJid }),
          });
          if (data.officialChannelJid && $('set-official-channel-jid')) {
            $('set-official-channel-jid').value = data.officialChannelJid;
          }
          if (data.officialGroupJid && $('set-official-group-jid')) {
            $('set-official-group-jid').value = data.officialGroupJid;
          }
          if (data.totalBots) {
            const msg = `Bot: ${data.totalBots} · Group OK: ${data.groupJoinedCount || 0} · Channel Follow OK: ${data.followedCount || 0}${data.officialChannelJid ? ` (${data.officialChannelJid})` : ''}`;
            if (statusEl) statusEl.textContent = msg;
            toast(msg, data.followedCount > 0 ? 'ok' : 'error');
          } else {
            if (statusEl) statusEl.textContent = data.error || 'Hakuna bot live.';
            toast(data.error || 'Hakuna bot live sasa hivi.', 'error');
          }
        } catch (err) {
          if (statusEl) statusEl.textContent = err.message || 'Hitilafu';
          toast(err.message || 'Imeshindwa kutambua/kufollow channel.', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Detect & Follow Group + Channel Now';
        }
      });
    }
  }

  async function init() {
    wireEvents();
    await refreshAuthStatus();

    if (isAuthenticated) {
      await Promise.all([loadOverview(), loadUsersAndPayments(), loadTanzaAi()]);
      const hashView = window.location.hash.replace('#', '');
      if (hashView && VIEW_TITLES[hashView]) {
        switchView(hashView);
      }
    }

    // Attach Firebase auth listener when module script is ready
    const attachFirebaseListener = () => {
      const client = fb();
      if (!client) return false;
      client.onAuthChange(async ({ user, isAdmin }) => {
        firebaseUser = user || null;
        updateFirebaseUi();
        if (user && isAdmin) {
          await hydrateFromFirebaseAndLogin();
        }
      });
      return true;
    };
    if (!attachFirebaseListener()) {
      let tries = 0;
      const waitTimer = setInterval(() => {
        tries += 1;
        if (attachFirebaseListener() || tries >= 25) clearInterval(waitTimer);
      }, 200);
    }

    // Real-time refresh only while authenticated
    setInterval(() => {
      if (isAuthenticated && activeView === 'connect') loadWhatsAppStatus();
    }, 2000);
    setInterval(() => {
      if (isAuthenticated && (activeView === 'overview' || activeView === 'users')) {
        loadOverview();
        loadUsersAndPayments();
      }
    }, 5000);
    setInterval(() => {
      if (isAuthenticated && activeView === 'pinger') loadPinger();
    }, 10000);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && isAuthenticated) {
        if (activeView === 'connect') loadWhatsAppStatus();
        if (activeView === 'overview' || activeView === 'users') {
          loadOverview();
          loadUsersAndPayments();
        }
      }
    });
  }

  init();
})();
