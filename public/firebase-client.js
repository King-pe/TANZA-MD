import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  getDocFromServer,
  setDoc,
  deleteDoc,
  query,
  where,
  limit,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

const BOOTSTRAPPED_ADMIN_EMAIL = 'peterjoram21@gmail.com';

let firebaseApp = null;
let auth = null;
let db = null;
let googleProvider = null;
let currentUser = null;
let authReady = false;
let initError = '';
let cachedConfig = null;
const authListeners = new Set();

function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid || null,
      email: auth?.currentUser?.email || null,
      emailVerified: auth?.currentUser?.emailVerified ?? null,
      isAnonymous: auth?.currentUser?.isAnonymous ?? null,
      tenantId: auth?.currentUser?.tenantId || null,
      providerInfo: (auth?.currentUser?.providerData || []).map((provider) => ({
        providerId: provider.providerId || null,
        email: provider.email || null,
      })),
    },
    operationType,
    path: path || null,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function toSafeId(raw, fallback = 'item') {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function clampInt(val, min, max, fallback) {
  const num = Math.round(Number(val));
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function truncateStr(val, maxLen) {
  return String(val ?? '').trim().slice(0, maxLen);
}

function digitsOnly(val, maxLen = 20) {
  return String(val ?? '').replace(/[^0-9]/g, '').slice(0, maxLen);
}

function sanitizeHttpUrl(val, allowEmpty = true) {
  const str = String(val ?? '').trim().slice(0, 300);
  if (!str) return allowEmpty ? '' : null;
  if (/^https?:\/\/.+/.test(str)) return str;
  return allowEmpty ? '' : null;
}

function sanitizeStringArray(arr, maxItems = 100, maxItemLen = 40) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => truncateStr(item, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function isAdminUser(user = currentUser) {
  if (!user || !user.emailVerified) return false;
  return String(user.email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;
}

async function testConnection() {
  if (!db) return false;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    // Permission denied on default-deny test doc still proves Firestore is reachable online
    return true;
  }
}

async function initFirebase() {
  if (firebaseApp) return { ok: true, authReady, user: currentUser };
  try {
    const res = await fetch('/firebase-applet-config.json', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Could not load firebase-applet-config.json (HTTP ${res.status})`);
    }
    cachedConfig = await res.json();
    firebaseApp = getApps().length ? getApp() : initializeApp(cachedConfig);
    // CRITICAL: Always pass firestoreDatabaseId explicitly (never default to '(default)')
    db = getFirestore(firebaseApp, cachedConfig.firestoreDatabaseId);
    auth = getAuth(firebaseApp);
    googleProvider = new GoogleAuthProvider();

    if (typeof window !== 'undefined') {
      testConnection();
    }

    onAuthStateChanged(auth, (user) => {
      currentUser = user || null;
      authReady = true;
      for (const cb of authListeners) {
        try {
          cb({ user: currentUser, authReady, isAdmin: isAdminUser(currentUser) });
        } catch (err) {
          console.warn('Firebase auth listener error:', err);
        }
      }
    });

    return { ok: true, projectId: cachedConfig.projectId, databaseId: cachedConfig.firestoreDatabaseId };
  } catch (err) {
    initError = err instanceof Error ? err.message : String(err);
    console.warn('Firebase init unavailable:', initError);
    return { ok: false, error: initError };
  }
}

function requireAdminUid() {
  if (!db || !auth?.currentUser) {
    throw new Error('Ingia kwanza na Google (Firebase Admin) ili kuhifadhi kwenye Firestore.');
  }
  if (!isAdminUser(auth.currentUser)) {
    throw new Error(`Akaunti ya admin (${BOOTSTRAPPED_ADMIN_EMAIL}) inahitajika.`);
  }
  return auth.currentUser.uid;
}

async function signInWithGoogle() {
  await initFirebase();
  if (!auth || !googleProvider) {
    throw new Error(initError || 'Firebase haijasanidiwa.');
  }
  const cred = await signInWithPopup(auth, googleProvider);
  currentUser = cred.user;
  authReady = true;
  return cred.user;
}

async function signOutGoogle() {
  if (!auth) return;
  await signOut(auth);
  currentUser = null;
}

async function getIdToken() {
  if (!auth?.currentUser) return '';
  try {
    return await auth.currentUser.getIdToken();
  } catch {
    return '';
  }
}

async function savePasscodeHash(passcodeHash) {
  const uid = requireAdminUid();
  const cleanHash = truncateStr(passcodeHash, 300);
  if (!/^[a-f0-9]+:[a-f0-9]+$/.test(cleanHash)) {
    return false;
  }
  const path = 'adminConfig/security';
  const ref = doc(db, 'adminConfig', 'security');
  try {
    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch {
      exists = false;
    }
    if (exists) {
      await setDoc(
        ref,
        {
          passcodeHash: cleanHash,
          passcodeConfigured: true,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } else {
      await setDoc(ref, {
        passcodeHash: cleanHash,
        passcodeConfigured: true,
        ownerUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, existsOrWriteOp(OperationType.WRITE), path);
  }
}

function existsOrWriteOp(fallback) {
  return fallback || OperationType.WRITE;
}

async function saveBotSettings(settings = {}) {
  const uid = requireAdminUid();
  const path = 'botSettings/global';
  const ref = doc(db, 'botSettings', 'global');
  const payload = {
    botName: truncateStr(settings.botName || 'Tanza-MD', 64) || 'Tanza-MD',
    mode: settings.mode === 'public' ? 'public' : 'private',
    prefix: truncateStr(settings.prefix || '.', 3) || '.',
    ownerNumber: digitsOnly(settings.ownerNumber || ''),
    deployedUrl: sanitizeHttpUrl(settings.deployedUrl || '', true),
    pingIntervalMs: clampInt(settings.pingIntervalMs, 60000, 3600000, 240000),
    menuImage: truncateStr(settings.menuImage || '/assets/kazamoyo/image_3181a184.png', 300),
    react: Boolean(settings.react),
    statusview: Boolean(settings.statusview),
    statusreact: settings.statusreact !== false,
    statusreactemoji: truncateStr(settings.statusreactemoji || 'auto', 12) || 'auto',
    statuscomment: Boolean(settings.statuscomment),
    statusreply: truncateStr(settings.statusreply || '', 200),
    antiBanEnabled: settings.antiBanEnabled !== false,
    antiBanMode: ['off', 'normal', 'strict'].includes(settings.antiBanMode) ? settings.antiBanMode : 'normal',
    autoTyping: settings.autoTyping !== false,
    autoAiPrivate: Boolean(settings.autoAiPrivate),
    autoAiGroup: Boolean(settings.autoAiGroup),
    antiKickEnabled: Boolean(settings.antiKickEnabled),
    autoRejoinEnabled: Boolean(settings.autoRejoinEnabled),
    antiRogueAdminEnabled: Boolean(settings.antiRogueAdminEnabled),
    ruleModerationEnabled: Boolean(settings.ruleModerationEnabled),
    blockLinks: Boolean(settings.blockLinks),
    warningLimit: clampInt(settings.warningLimit, 1, 10, 2),
    allowOwnerBypassProtection: Boolean(settings.allowOwnerBypassProtection),
    bannedWords: sanitizeStringArray(settings.bannedWords, 100, 40),
    pairedAiUsers: sanitizeStringArray(settings.pairedAiUsers, 100, 20).map((p) => digitsOnly(p, 20)).filter(Boolean),
    ownerUid: uid,
    updatedAt: serverTimestamp(),
  };

  try {
    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch {
      exists = false;
    }
    if (exists) {
      const { ownerUid, ...updateFields } = payload;
      await setDoc(ref, updateFields, { merge: true });
    } else {
      await setDoc(ref, payload);
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function saveDeviceStatus(status = {}) {
  const uid = requireAdminUid();
  const path = 'deviceStatus/whatsapp';
  const ref = doc(db, 'deviceStatus', 'whatsapp');
  const payload = {
    connected: Boolean(status.connected),
    connectionStatus: truncateStr(status.connectionStatus || 'starting', 64) || 'starting',
    browserLabel: truncateStr(status.browserLabel || 'Google Chrome (Ubuntu)', 80),
    phone: digitsOnly(status.user?.phone || status.phone || ''),
    name: truncateStr(status.user?.name || status.name || '', 80),
    lastError: truncateStr(status.lastError || '', 300),
    sessionPersisted: Boolean(status.sessionPersisted),
    ownerUid: uid,
    updatedAt: serverTimestamp(),
  };

  try {
    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch {
      exists = false;
    }
    if (exists) {
      const { ownerUid, ...updateFields } = payload;
      await setDoc(ref, updateFields, { merge: true });
    } else {
      await setDoc(ref, payload);
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function saveBotSession(session = {}) {
  const uid = requireAdminUid();
  const sessionId = toSafeId(session?.sessionId || '');
  if (!sessionId || sessionId.length < 4) return false;
  const path = `botSessions/${sessionId}`;
  const ref = doc(db, 'botSessions', sessionId);
  const payload = {
    sessionId: sessionId.slice(0, 64),
    phone: digitsOnly(session?.phone || ''),
    name: truncateStr(session?.name || 'Tanza-MD', 80),
    method: session?.method === 'qr' ? 'qr' : 'pair',
    status: truncateStr(session?.status || 'offline', 40) || 'offline',
    connected: Boolean(session?.connected),
    isRegistered: session?.isRegistered !== false,
    lastSeenAt: truncateStr(session?.lastSeenAt || new Date().toISOString(), 64),
    ownerUid: uid,
    updatedAt: serverTimestamp(),
  };
  try {
    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch {
      exists = false;
    }
    if (exists) {
      const { ownerUid, sessionId: _sid, ...updateFields } = payload;
      await setDoc(ref, updateFields, { merge: true });
    } else {
      await setDoc(ref, payload);
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function savePingTarget(target) {
  const uid = requireAdminUid();
  const safeUrl = sanitizeHttpUrl(target?.url, false);
  if (!safeUrl) return false;
  const targetId = toSafeId(target.id || `t_${Date.now()}`);
  const path = `pingTargets/${targetId}`;
  const ref = doc(db, 'pingTargets', targetId);

  try {
    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch {
      exists = false;
    }
    const baseData = {
      label: truncateStr(target.label || 'Deployed Bot URL', 60) || 'Deployed Bot URL',
      url: safeUrl,
      enabled: target.enabled !== false,
      updatedAt: serverTimestamp(),
    };
    if (exists) {
      await setDoc(ref, baseData, { merge: true });
    } else {
      const createData = {
        ...baseData,
        ownerUid: uid,
        createdAt: serverTimestamp(),
      };
      if (target.lastStatus != null) createData.lastStatus = clampInt(target.lastStatus, 0, 599, 0);
      if (target.lastLatencyMs != null) createData.lastLatencyMs = clampInt(target.lastLatencyMs, 0, 60000, 0);
      if (typeof target.lastOk === 'boolean') createData.lastOk = target.lastOk;
      if (target.lastCheckedAt) createData.lastCheckedAt = truncateStr(target.lastCheckedAt, 64);
      await setDoc(ref, createData);
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function deletePingTarget(targetId) {
  requireAdminUid();
  const safeId = toSafeId(targetId);
  const path = `pingTargets/${safeId}`;
  try {
    await deleteDoc(doc(db, 'pingTargets', safeId));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function savePingLog(entry) {
  const uid = requireAdminUid();
  const logId = toSafeId(
    entry?.id || `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  );
  const path = `pingLogs/${logId}`;
  try {
    const payload = {
      label: truncateStr(entry?.label || '', 60),
      url: truncateStr(entry?.url || '', 300),
      statusCode: clampInt(entry?.statusCode, 0, 599, 0),
      latencyMs: clampInt(entry?.latencyMs, 0, 60000, 0),
      ok: Boolean(entry?.ok),
      checkedAt: truncateStr(entry?.checkedAt || new Date().toISOString(), 64),
      ownerUid: uid,
      createdAt: serverTimestamp(),
    };
    if (entry?.targetId) payload.targetId = toSafeId(entry.targetId);
    if (entry?.error) payload.error = truncateStr(entry.error, 200);
    await setDoc(doc(db, 'pingLogs', logId), payload);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

async function saveBannedUser(user) {
  const uid = requireAdminUid();
  const phone = digitsOnly(user?.phone || '');
  if (phone.length < 6) return false;
  const path = `bannedUsers/${phone}`;
  const ref = doc(db, 'bannedUsers', phone);
  try {
    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch {
      exists = false;
    }
    const baseData = {
      phone,
      banReason: truncateStr(user?.banReason || user?.reason || 'Kuvunja sheria za group', 200) || 'Kuvunja sheria za group',
      warnings: clampInt(user?.warnings, 0, 100, 0),
      banned: user?.banned !== false,
      apologyPending: Boolean(user?.apologyPending),
      updatedAt: serverTimestamp(),
    };
    if (exists) {
      await setDoc(ref, baseData, { merge: true });
    } else {
      await setDoc(ref, {
        ...baseData,
        ownerUid: uid,
        createdAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function deleteBannedUser(phone) {
  requireAdminUid();
  const cleanPhone = digitsOnly(phone);
  if (cleanPhone.length < 6) return false;
  const path = `bannedUsers/${cleanPhone}`;
  try {
    await deleteDoc(doc(db, 'bannedUsers', cleanPhone));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function saveGroupGuard(group) {
  const uid = requireAdminUid();
  const groupId = toSafeId(group?.id || group?.groupJid || '');
  if (!groupId) return false;
  const path = `groupGuards/${groupId}`;
  const ref = doc(db, 'groupGuards', groupId);
  const suspendedAdmins = Array.isArray(group?.suspendedAdmins) ? group.suspendedAdmins : [];
  const suspendedCount = suspendedAdmins.filter((a) => !a.restored).length;
  const apologyCount = suspendedAdmins.filter((a) => !a.restored && a.apologized).length;

  try {
    let exists = false;
    try {
      const snap = await getDoc(ref);
      exists = snap.exists();
    } catch {
      exists = false;
    }
    const baseData = {
      groupJid: truncateStr(group?.id || group?.groupJid || groupId, 120),
      subject: truncateStr(group?.subject || 'WhatsApp Group', 120),
      lockdownActive: Boolean(group?.lockdownActive),
      suspendedCount: clampInt(suspendedCount, 0, 1000, 0),
      apologyCount: clampInt(apologyCount, 0, 1000, 0),
      updatedAt: serverTimestamp(),
    };
    if (exists) {
      await setDoc(ref, baseData, { merge: true });
    } else {
      await setDoc(ref, { ...baseData, ownerUid: uid });
    }

    for (const adm of suspendedAdmins.slice(0, 25)) {
      const phone = digitsOnly(adm.phone);
      if (phone.length < 6) continue;
      const admRef = doc(db, 'groupGuards', groupId, 'suspendedAdmins', phone);
      let admExists = false;
      try {
        const admSnap = await getDoc(admRef);
        admExists = admSnap.exists();
      } catch {
        admExists = false;
      }
      const admBase = {
        phone,
        role: adm.role === 'offender' ? 'offender' : 'lockdown',
        apologized: Boolean(adm.apologized),
        apologyText: truncateStr(adm.apologyText || '', 300),
        restored: Boolean(adm.restored),
        updatedAt: serverTimestamp(),
      };
      if (admExists) {
        await setDoc(admRef, admBase, { merge: true });
      } else {
        await setDoc(admRef, {
          ...admBase,
          ownerUid: uid,
          createdAt: serverTimestamp(),
        });
      }
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function saveAiStudioLog(entry) {
  const uid = requireAdminUid();
  const logId = toSafeId(
    entry?.id || `ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  );
  const path = `aiStudioLogs/${logId}`;
  try {
    await setDoc(doc(db, 'aiStudioLogs', logId), {
      endpointId: toSafeId(entry?.endpointId || 'text').slice(0, 64),
      method: entry?.method === 'GET' ? 'GET' : 'POST',
      path: truncateStr(entry?.path || '/text', 120) || '/text',
      status: clampInt(entry?.status, 0, 599, 0),
      latencyMs: clampInt(entry?.latencyMs, 0, 60000, 0),
      ok: Boolean(entry?.ok),
      ownerUid: uid,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

async function loadAllFromFirestore() {
  const uid = requireAdminUid();
  const out = {
    passcodeHash: '',
    settings: null,
    deviceStatus: null,
    botSessions: [],
    pingTargets: [],
    pingLogs: [],
    groupGuards: [],
    bannedUsers: [],
    aiStudioLogs: [],
  };

  // Single-document admin reads
  try {
    const secSnap = await getDoc(doc(db, 'adminConfig', 'security'));
    if (secSnap.exists()) {
      out.passcodeHash = secSnap.data()?.passcodeHash || '';
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'adminConfig/security');
  }

  try {
    const setSnap = await getDoc(doc(db, 'botSettings', 'global'));
    if (setSnap.exists()) {
      out.settings = setSnap.data();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'botSettings/global');
  }

  try {
    const devSnap = await getDoc(doc(db, 'deviceStatus', 'whatsapp'));
    if (devSnap.exists()) {
      out.deviceStatus = devSnap.data();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'deviceStatus/whatsapp');
  }

  // Scoped bounded list queries aligned with security rules
  const listTasks = [
    ['botSessions', 'botSessions', 100],
    ['pingTargets', 'pingTargets', 50],
    ['pingLogs', 'pingLogs', 30],
    ['groupGuards', 'groupGuards', 30],
    ['bannedUsers', 'bannedUsers', 50],
    ['aiStudioLogs', 'aiStudioLogs', 30],
  ];

  for (const [colName, key, maxDocs] of listTasks) {
    try {
      const q = query(
        collection(db, colName),
        where('ownerUid', '==', uid),
        limit(maxDocs)
      );
      const snap = await getDocs(q);
      out[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, colName);
    }
  }

  return out;
}

async function syncAllNow(snapshot) {
  requireAdminUid();
  if (!snapshot) return false;
  if (snapshot.passcodeHash) {
    await savePasscodeHash(snapshot.passcodeHash);
  }
  if (snapshot.settings) {
    await saveBotSettings(snapshot.settings);
  }
  if (snapshot.deviceStatus) {
    await saveDeviceStatus(snapshot.deviceStatus);
  }
  for (const bs of (snapshot.botSessions || []).slice(0, 50)) {
    await saveBotSession(bs);
  }
  for (const target of (snapshot.pingTargets || []).slice(0, 20)) {
    await savePingTarget(target);
  }
  for (const log of (snapshot.pingLogs || []).slice(0, 10)) {
    await savePingLog(log);
  }
  for (const g of (snapshot.groupGuards || []).slice(0, 20)) {
    await saveGroupGuard(g);
  }
  for (const b of (snapshot.bannedUsers || []).slice(0, 30)) {
    await saveBannedUser(b);
  }
  for (const ai of (snapshot.aiStudioLogs || []).slice(0, 10)) {
    await saveAiStudioLog(ai);
  }
  return true;
}

window.TanzaFirebase = {
  initFirebase,
  signInWithGoogle,
  signOutGoogle,
  getIdToken,
  getUser: () => currentUser,
  isAdminUser: () => isAdminUser(currentUser),
  isReady: () => authReady,
  getConfigInfo: () =>
    cachedConfig
      ? { projectId: cachedConfig.projectId, databaseId: cachedConfig.firestoreDatabaseId }
      : null,
  onAuthChange(cb) {
    authListeners.add(cb);
    if (authReady) {
      cb({ user: currentUser, authReady, isAdmin: isAdminUser(currentUser) });
    }
    return () => authListeners.delete(cb);
  },
  loadAllFromFirestore,
  savePasscodeHash,
  saveBotSettings,
  saveDeviceStatus,
  saveBotSession,
  savePingTarget,
  deletePingTarget,
  savePingLog,
  saveBannedUser,
  deleteBannedUser,
  saveGroupGuard,
  saveAiStudioLog,
  syncAllNow,
};

// Boot immediately when loaded in browser
if (typeof window !== 'undefined') {
  initFirebase();
}
