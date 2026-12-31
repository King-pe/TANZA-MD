(function () {
  const $ = (id) => document.getElementById(id);

  let lastCode = '';
  let shareUrl = window.location.href;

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

  function renderLockedBadge(targetEl, label) {
    targetEl.textContent = '';
    const span = document.createElement('span');
    span.className = 'conn-inline-badge';
    span.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>' +
      '<svg class="icon-lock" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>';
    const txt = document.createElement('span');
    txt.textContent = label;
    span.appendChild(txt);
    targetEl.appendChild(span);
  }

  async function refreshStatus() {
    try {
      const resp = await fetch('/api/public/status', { cache: 'no-store' });
      const data = await resp.json();
      if (!data?.ok) return;

      if (data.connectUrl) shareUrl = data.connectUrl;

      const ka = data.keepAlive || {};
      $('pub-keepalive-state').textContent = ka.active ? 'Active' : 'Standby';
      $('pub-ping-meta').textContent = `Pings: ${ka.totalPings || 0} · Uptime: ${formatUptime(ka.uptimeSeconds)}`;

      const isLocked = Boolean(data.connected && data.sessionLocked);
      const badge = $('pub-status-badge');
      const qrImg = $('pub-qr-img');
      const lockedPanel = $('pub-locked-panel');
      const empty = $('pub-qr-empty');
      const pairBtn = $('pub-pair-btn');
      const phoneInput = $('pub-phone');

      if (isLocked) {
        renderLockedBadge(badge, 'Connected & Locked');
        $('pub-qr-label').textContent = 'Live 24/7';
        qrImg.classList.add('hidden');
        empty.classList.add('hidden');
        lockedPanel.classList.remove('hidden');
        $('pub-locked-desc').textContent = `Imeunganishwa kama ${data.browserLabel || 'Google Chrome (Ubuntu)'}. Bot inaendelea kufanya kazi hata ukiwa offline.`;
        $('pub-locked-meta').textContent = data.verifiedAt
          ? `Verified · ${new Date(data.verifiedAt).toLocaleTimeString()}`
          : 'Verified live';
        pairBtn.disabled = true;
        phoneInput.disabled = true;
        $('pub-pair-result').classList.add('hidden');
        return;
      }

      if (!data.publicPairingEnabled) {
        pairBtn.disabled = true;
        phoneInput.disabled = true;
        showNotice('Uunganishaji wa umma umefungwa kwa sasa na mmiliki.', '');
      } else {
        pairBtn.disabled = false;
        phoneInput.disabled = false;
      }

      badge.textContent = data.qrAvailable ? 'Waiting for scan' : (data.connectionStatus || 'Connecting');
      $('pub-qr-label').textContent = data.qrAvailable ? 'Scan sasa' : 'Subiri';
      lockedPanel.classList.add('hidden');

      if (data.qrAvailable && data.qrDataUrl && data.publicPairingEnabled) {
        qrImg.src = data.qrDataUrl;
        qrImg.classList.remove('hidden');
        empty.classList.add('hidden');
      } else {
        qrImg.classList.add('hidden');
        empty.classList.remove('hidden');
        if (!data.publicPairingEnabled) {
          $('pub-empty-title').textContent = 'Imefungwa kwa sasa';
          $('pub-empty-desc').textContent = 'Wasiliana na mmiliki wa bot ili akuunganishe.';
        } else {
          $('pub-empty-title').textContent = 'Inaandaa QR Code';
          $('pub-empty-desc').textContent = 'QR code itaonekana hapa punde au tumia Pairing Code upande wa kushoto.';
        }
      }
    } catch {
      $('pub-status-badge').textContent = 'Offline';
    }
  }

  $('pub-pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = $('pub-phone').value.trim();
    if (!phone) return;
    const btn = $('pub-pair-btn');
    btn.disabled = true;
    btn.textContent = 'Inatengeneza...';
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
      lastCode = data.pairingCode || '';
      $('pub-pair-code').textContent = lastCode || '----';
      $('pub-pair-result').classList.remove('hidden');
      showNotice('Pairing code iko tayari. Iweke kwenye WhatsApp → Linked Devices.', 'ok');
    } catch (err) {
      showNotice(err.message || 'Hitilafu ya mtandao.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Pata Pairing Code';
    }
  });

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

  $('pub-refresh-btn').addEventListener('click', refreshStatus);

  refreshStatus();
  setInterval(refreshStatus, 2500);
})();
