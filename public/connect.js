(function () {
  const $ = (id) => document.getElementById(id);

  let activeSessionId = '';
  let lastCode = '';
  let shareUrl = window.location.href;
  let lastMode = '';

  function formatUptime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m`;
    return `${s}s`;
  }

  function showNotice(text, kind) {
    const el = $('pub-pair-msg');
    if (!text) {
      el.classList.add('hidden');
      el.textContent = '';
      el.className = 'public-notice hidden';
      return;
    }
    el.textContent = text;
    el.className = `public-notice ${kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : ''}`;
  }

  function resetForNewUser() {
    activeSessionId = '';
    lastCode = '';
    lastMode = '';
    try {
      sessionStorage.removeItem('tanza_connect_sid');
    } catch {}
    $('pub-phone').value = '';
    $('pub-phone').disabled = false;
    $('pub-pair-btn').disabled = false;
    $('pub-pair-another').classList.add('hidden');
    $('pub-pair-result').classList.add('hidden');
    $('pub-qr-img').classList.add('hidden');
    $('pub-connected-panel').classList.add('hidden');
    $('pub-qr-empty').classList.remove('hidden');
    $('pub-empty-title').textContent = 'Bonyeza kupata QR Code yako';
    $('pub-empty-desc').textContent =
      'Kila mtumiaji anapata QR code yake ya kipekee — haiingiliani na watumiaji wengine.';
    $('pub-qr-label').textContent = 'Tayari';
    const qrTextEl = $('pub-qr-btn-text') || $('pub-qr-btn');
    qrTextEl.textContent = 'Tengeneza QR Code';
    showNotice('', '');
  }

  async function refreshStatus() {
    try {
      const qs = activeSessionId ? `?sessionId=${encodeURIComponent(activeSessionId)}` : '';
      const resp = await fetch(`/api/public/status${qs}`, { cache: 'no-store' });
      const data = await resp.json();
      if (!data?.ok) return;

      if (data.connectUrl) shareUrl = data.connectUrl;

      const totalConnected = Number(data.totalConnected) || 0;
      const activeOnline = Number(data.activeOnline) || 0;
      $('pub-total-badge').textContent = `Waliounganisha: ${totalConnected}`;
      $('pub-total-count').textContent = String(totalConnected);
      $('pub-online-count').textContent = String(activeOnline);

      const ka = data.keepAlive || {};
      $('pub-ping-meta').textContent = `Keep-Alive: ${ka.active ? 'Active' : 'Standby'} · Pings: ${ka.totalPings || 0} · Uptime: ${formatUptime(ka.uptimeSeconds)}`;

      const pairingEnabled = data.publicPairingEnabled !== false;
      $('pub-pair-btn').disabled = !pairingEnabled;
      $('pub-qr-btn').disabled = !pairingEnabled;
      if (!pairingEnabled) {
        showNotice('Uunganishaji wa umma umefungwa kwa sasa na mmiliki.', '');
      }

      const mine = data.mySession;
      if (!mine) return;

      const qrImg = $('pub-qr-img');
      const connectedPanel = $('pub-connected-panel');
      const empty = $('pub-qr-empty');

      if (mine.connected) {
        qrImg.classList.add('hidden');
        empty.classList.add('hidden');
        connectedPanel.classList.remove('hidden');
        $('pub-connected-desc').textContent = `Imeunganishwa${mine.name ? ` kama ${mine.name}` : ''}. Bot yako iko live saa 24 — andika .menu kwenye WhatsApp.`;
        $('pub-connected-meta').textContent = mine.phoneMasked
          ? `${mine.phoneMasked} · ${mine.method === 'qr' ? 'QR Scan' : 'Pairing Code'}`
          : 'Live 24/7';
        $('pub-qr-label').textContent = 'Imeunganishwa';
        ($('pub-qr-btn-text') || $('pub-qr-btn')).textContent = 'Scan Namba Nyingine';
        $('pub-pair-another').classList.remove('hidden');
        $('pub-pair-result').classList.add('hidden');
        showNotice('Hongera! WhatsApp yako imeunganishwa na imehesabiwa.', 'ok');
        return;
      }

      if (mine.method === 'qr' || lastMode === 'qr') {
        connectedPanel.classList.add('hidden');
        if (mine.qrAvailable && mine.qrDataUrl) {
          qrImg.src = mine.qrDataUrl;
          qrImg.classList.remove('hidden');
          empty.classList.add('hidden');
          $('pub-qr-label').textContent = 'Scan sasa';
          ($('pub-qr-btn-text') || $('pub-qr-btn')).textContent = 'Refresh QR';
        } else {
          qrImg.classList.add('hidden');
          empty.classList.remove('hidden');
          $('pub-empty-title').textContent = mine.status === 'completing_link' ? 'Inakamilisha muunganisho...' : 'Inaandaa QR Code...';
          $('pub-empty-desc').textContent = 'Subiri sekunde chache QR code yako itaonekana hapa.';
        }
      } else if (mine.method === 'pair') {
        if (mine.status === 'completing_link') {
          $('pub-pair-status-hint').textContent = 'Code imekubaliwa! Inakamilisha kuunganisha WhatsApp...';
        } else if (mine.status === 'error' || mine.status === 'logged_out') {
          showNotice(mine.lastError || 'Session imekatika. Omba code mpya.', 'error');
        }
      }
    } catch {
      $('pub-total-badge').textContent = 'Offline';
    }
  }

  $('pub-pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = $('pub-phone').value.trim();
    if (!phone) return;
    const btn = $('pub-pair-btn');
    const btnText = $('pub-pair-btn-text') || btn;
    btn.disabled = true;
    btnText.textContent = 'Inatengeneza...';
    showNotice('', '');
    try {
      const resp = await fetch('/api/public/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Tanza-MD' },
        body: JSON.stringify({ phoneNumber: phone }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        showNotice(data.error || 'Imeshindwa kutengeneza pairing code.', 'error');
        return;
      }
      activeSessionId = data.sessionId || '';
      lastMode = 'pair';
      try {
        if (activeSessionId) sessionStorage.setItem('tanza_connect_sid', activeSessionId);
      } catch {}
      lastCode = data.pairingCode || '';
      $('pub-pair-code').textContent = lastCode || '----';
      $('pub-pair-status-hint').textContent =
        'Fungua WhatsApp → Linked Devices → Link a device → Link with phone number instead.';
      $('pub-pair-result').classList.remove('hidden');
      $('pub-pair-another').classList.remove('hidden');
      $('pub-connected-panel').classList.add('hidden');
      showNotice('Pairing code yako iko tayari! Watu wengine pia wanaweza kuunganisha muda wowote.', 'ok');
      refreshStatus();
    } catch (err) {
      showNotice(err.message || 'Hitilafu ya mtandao.', 'error');
    } finally {
      btn.disabled = false;
      ($('pub-pair-btn-text') || btn).textContent = 'Pata Pairing Code';
    }
  });

  $('pub-qr-btn').addEventListener('click', async () => {
    const btn = $('pub-qr-btn');
    const qrText = $('pub-qr-btn-text') || btn;
    btn.disabled = true;
    qrText.textContent = 'Inaandaa QR...';
    showNotice('', '');
    try {
      const resp = await fetch('/api/public/qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Tanza-MD' },
        body: JSON.stringify({}),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        showNotice(data.error || 'Imeshindwa kuandaa QR code.', 'error');
        return;
      }
      activeSessionId = data.sessionId || '';
      lastMode = 'qr';
      try {
        if (activeSessionId) sessionStorage.setItem('tanza_connect_sid', activeSessionId);
      } catch {}
      if (data.qrAvailable && data.qrDataUrl) {
        $('pub-qr-img').src = data.qrDataUrl;
        $('pub-qr-img').classList.remove('hidden');
        $('pub-qr-empty').classList.add('hidden');
        $('pub-connected-panel').classList.add('hidden');
        $('pub-qr-label').textContent = 'Scan sasa';
      } else {
        $('pub-qr-empty').classList.remove('hidden');
        $('pub-empty-title').textContent = 'Inaandaa QR Code...';
        $('pub-empty-desc').textContent = 'Subiri sekunde chache itaonekana hapa.';
      }
      refreshStatus();
    } catch (err) {
      showNotice(err.message || 'Hitilafu ya mtandao.', 'error');
    } finally {
      btn.disabled = false;
      ($('pub-qr-btn-text') || btn).textContent = 'Tengeneza QR Code';
    }
  });

  $('pub-pair-another').addEventListener('click', resetForNewUser);

  $('pub-copy-code').addEventListener('click', () => {
    if (!lastCode) return;
    navigator.clipboard?.writeText(lastCode.replace(/-/g, '')).then(() => {
      showNotice('Code imenakiliwa.', 'ok');
    });
  });

  $('pub-copy-link').addEventListener('click', () => {
    navigator.clipboard?.writeText(shareUrl).then(() => {
      $('pub-copy-link').textContent = 'Copied!';
      setTimeout(() => { $('pub-copy-link').textContent = 'Copy Link'; }, 1800);
    });
  });

  try {
    const saved = sessionStorage.getItem('tanza_connect_sid') || '';
    if (saved) activeSessionId = saved;
  } catch {}

  refreshStatus();
  setInterval(refreshStatus, 2500);
})();
