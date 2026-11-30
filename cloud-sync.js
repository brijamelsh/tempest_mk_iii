/* Tempest Mk III shared campaign synchronization (Supabase).
   All untrusted data remains subject to Supabase RLS. No secret keys here. */
(() => {
  'use strict';
  const cfg = window.TEMPEST_CLOUD_CONFIG || {};
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(String(cfg.url || ''))
    && /^sb_publishable_|^eyJ/.test(String(cfg.publishableKey || ''));
  const $ = id => document.getElementById(id);
  const status = $('cloudStatus');
  const badge = $('saveState');
  const signIn = $('cloudSignIn');
  const sessionButtons = $('cloudSessionButtons');
  const initializeButton = $('cloudInitialize');
  const conflictBox = $('cloudConflict');
  const cloudEmail = $('cloudEmail');
  const cloudPassword = $('cloudPassword');
  let profile = null;
  const authText = $('cloudAuthText');
  const safeError = err => String(err?.message || err || 'Unknown error').slice(0, 240);
  const client = configured && window.supabase?.createClient
    ? window.supabase.createClient(cfg.url.replace(/\/$/, ''), cfg.publishableKey, {
        auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
      }) : null;

  let session = null;
  let ready = false;
  let revision = null;
  let syncedDoc = null;
  let dirty = false;
  let saving = false;
  let blocked = false;
  let debounceId = null;
  let pollingId = null;
  let channel = null;
  let lastKnownUpdate = '';
  let lastPollAt = 0;
  let authSequence = 0;

  const clone = value => JSON.parse(JSON.stringify(value));
  const serialize = value => JSON.stringify(value);
  const app = window.TempestApp;
  function display(message, tone = 'neutral') {
    status.textContent = message;
    status.dataset.tone = tone;
    if (badge) {
      badge.textContent = message.length > 29 ? message.slice(0, 27) + '…' : message;
      badge.classList.toggle('off', tone === 'error' || tone === 'warn');
      badge.title = message;
    }
  }
  function setButtons() {
    signIn.hidden = !!session || !client;
    sessionButtons.hidden = !session;
    $('cloudUser').textContent = profile ? (profile.username + ' · ' + profile.crew_role) : (session?.user?.email || '');
    $('cloudKeepMine').hidden = profile?.crew_role !== 'Admin';
    initializeButton.hidden = !(session && profile?.crew_role === 'Admin' && !ready && revision !== null && syncedDoc === null);
    conflictBox.hidden = !blocked;
  }
  function isEditing() {
    const el = document.activeElement;
    return el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el !== cloudEmail;
  }
  function normalizeDoc(d) {
    return d && typeof d === 'object' && !Array.isArray(d) && d.version === 1 ? d : null;
  }
  function capture() { return clone(app.getState()); }
  function applyRemote(doc) {
    const parsed = normalizeDoc(doc);
    if (!parsed) throw new Error('The shared ship record is not compatible with this sheet.');
    api.applyingRemote = true;
    try {
      const current = capture();
      if (serialize(current) !== serialize(parsed)) {
        try { window.localStorage.setItem('tempest-mk3-pre-cloud-backup', JSON.stringify({ savedAt:new Date().toISOString(), document:current })); } catch (_) {}
      }
      app.setState(clone(parsed));
    }
    finally { api.applyingRemote = false; }
  }
  function onLocalChange() {
    if (!session || !ready || api.applyingRemote) return;
    const current = serialize(capture());
    if (syncedDoc && serialize(syncedDoc) === current && !dirty) return;
    dirty = true;
    if (blocked) return;
    display('Unsaved group changes · syncing…', 'warn');
    clearTimeout(debounceId);
    debounceId = setTimeout(() => { void pushChanges(); }, 800);
  }
  async function getServerRecord() {
    const { data, error } = await client.from('tempest_ship_state')
      .select('document,revision,updated_at').eq('id', 1).single();
    if (error) throw error;
    return data;
  }
  async function fetchRemote(options = {}) {
    if (!session || saving) return;
    if (dirty && !options.force) return;
    try {
      const data = await getServerRecord();
      const rev = Number(data.revision);
      if (!Number.isSafeInteger(rev)) throw new Error('Unexpected shared revision');
      if (revision !== null && rev === revision && !options.force) return;
      if (options.manual && dirty) { setConflict('You have unsaved changes on this device.'); return; }
      if (!options.force && isEditing()) return;
      if (!normalizeDoc(data.document)) {
        revision = rev;
        syncedDoc = null;
        ready = false;
        dirty = false;
        display('Shared record not initialized', 'warn');
        setButtons();
        return;
      }
      applyRemote(data.document);
      revision = rev;
      syncedDoc = clone(data.document);
      lastKnownUpdate = data.updated_at;
      ready = true;
      dirty = false;
      blocked = false;
      display(`Shared · synced ${new Date(data.updated_at).toLocaleTimeString()}`, 'success');
      setButtons();
    } catch (err) {
      display('Shared record unavailable: ' + safeError(err), 'error');
    }
  }
  function setConflict(message) {
    dirty = true;
    blocked = true;
    clearTimeout(debounceId);
    $('cloudConflictText').textContent = message + ' Another player may have saved changes. Export a backup before choosing how to resolve this.';
    display('Save conflict · choose resolution', 'error');
    setButtons();
  }
  async function pushChanges() {
    if (!session || !ready || !dirty || blocked || saving) return;
    if (revision === null) return;
    saving = true;
    clearTimeout(debounceId);
    const snapshot = capture();
    const expected = revision;
    display('Saving to group…', 'warn');
    try {
      const { data, error } = await client.rpc('tempest_write_state', {
        p_expected_revision: expected, p_document: snapshot
      });
      if (error) {
        if (/stale_revision|40001|serialization failure/i.test(safeError(error) + ' ' + (error.code || ''))) {
          setConflict('The group record changed before your save completed.');
          return;
        }
        throw error;
      }
      const updated = Array.isArray(data) ? data[0] : data;
      const newRevision = Number(updated?.revision);
      if (!Number.isSafeInteger(newRevision)) throw new Error('Missing revision from save');
      revision = newRevision;
      syncedDoc = clone(snapshot);
      lastKnownUpdate = updated?.updated_at || new Date().toISOString();
      dirty = serialize(capture()) !== serialize(snapshot);
      display(dirty ? 'New changes pending…' : 'Saved to shared campaign', dirty ? 'warn' : 'success');
    } catch (err) {
      display('Offline or save failed · kept locally: ' + safeError(err), 'error');
    } finally {
      saving = false;
      if (dirty && !blocked) {
        clearTimeout(debounceId);
        debounceId = setTimeout(() => { void pushChanges(); }, 3500);
      }
    }
  }
  async function initializeShared() {
    if (!session || revision === null || ready) return;
    if (!confirm('Create the group’s first shared record using THIS BROWSER’S current ship sheet? The data will become visible to approved players.')) return;
    ready = true;
    dirty = true;
    initializeButton.hidden = true;
    await pushChanges();
  }
  async function resolveConflict(mode) {
    if (!session) return;
    if (mode === 'reload') {
      if (!confirm('Discard this device’s unsaved edits and load the shared ship state? Export JSON first if you need a backup.')) return;
      blocked = false; dirty = false; revision = null; await fetchRemote({force:true});
      return;
    }
    if (mode === 'overwrite') {
      if (!confirm('REPLACE the newest shared ship state with this browser’s version? Changes other players made may be lost. Continue only if you have compared records.')) return;
      try {
        const data = await getServerRecord();
        revision = Number(data.revision);
        blocked = false;
        dirty = true;
        await pushChanges();
      } catch (err) {
        blocked = true;
        display('Could not retry: ' + safeError(err), 'error');
        setButtons();
      }
    }
  }
  function stopWatch() {
    clearInterval(pollingId);
    pollingId = null;
    if (channel) { void client.removeChannel(channel); channel = null; }
  }
  function watchShared() {
    stopWatch();
    const every = Math.max(3000, Number(cfg.pollIntervalMs) || 6000);
    pollingId = setInterval(async () => {
      if (blocked || saving) return;
      if (!ready) { if (revision !== null) await fetchRemote(); return; }
      if (dirty) { await pushChanges(); return; }
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastPollAt < every * 0.6) return;
      lastPollAt = Date.now();
      await fetchRemote();
    }, every);
    // Best-effort immediate notifications. Polling continues as a fallback.
    try {
      channel = client.channel('tempest-shared-record')
        .on('postgres_changes', { event:'UPDATE', schema:'public', table:'tempest_ship_state', filter:'id=eq.1' }, () => {
          if (!dirty && !blocked && !saving) void fetchRemote();
        }).subscribe();
    } catch (_) { /* polling is sufficient */ }
  }
  async function startSession(nextSession) {
    if (session?.user?.id && session.user.id === nextSession?.user?.id && authSequence > 0) return;
    const seq = ++authSequence;
    stopWatch();
    session = nextSession || null;
    profile = null;
    ready = false;
    revision = null;
    syncedDoc = null;
    dirty = false;
    saving = false;
    blocked = false;
    setButtons();
    if (!session) { display('Private local save · sign in to share', 'warn'); return; }
    display('Checking campaign access…', 'warn');
    try {
      const {data, error} = await client.rpc('tempest_is_member');
      if (seq !== authSequence) return;
      if (error) throw error;
      if (data !== true) {
        display('Not on crew allowlist · ask organizer', 'error');
        $('cloudUser').textContent = 'Account not approved';
        return;
      }
      const profileResult = await client.from('tempest_allowed_emails').select('username,crew_role').eq('email',session.user.email.toLowerCase()).single();
      if (profileResult.error) throw profileResult.error;
      profile = profileResult.data;
      setButtons();
      await fetchRemote({force:true});
      if (seq !== authSequence) return;
      watchShared();
    } catch (err) {
      display('Access check failed: ' + safeError(err), 'error');
    }
  }
  const api = window.TempestCloud = {
    applyingRemote:false,
    changed:onLocalChange,
    get connected() { return !!session && ready; },
    get dirty() { return dirty; }
  };
  if (!app) { display('Local only · sheet interface unavailable', 'error'); return; }
  if (!client) {
    display(configured ? 'Cloud library unavailable · local save active' : 'Local only · configure shared sync', 'warn');
    signIn.hidden = true;
    sessionButtons.hidden = true;
    return;
  }
  display('Checking sign-in…', 'warn');
  setButtons();
  $('cloudLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = cloudEmail.value.trim();
    const password = cloudPassword.value;
    if (!/^[A-Za-z][A-Za-z0-9_-]{1,31}$/.test(username)) {
      display('Enter a valid crew username', 'error');
      return;
    }
    display('Signing in…', 'warn');
    const {error} = await client.auth.signInWithPassword({
      email: username.toLowerCase() + '@tempest.invalid', password
    });
    cloudPassword.value = '';
    if (error) display('Invalid login or account not yet active', 'error');
    else display('Signed in · loading group record…', 'success');
  });
  const passDialog = $('cloudPasswordDialog');
  $('cloudChangePassword').addEventListener('click', () => {
    $('cloudNewPassword').value = '';
    $('cloudConfirmPassword').value = '';
    $('cloudPassFeedback').textContent = '';
    passDialog.showModal();
  });
  $('cloudCancelPassword').addEventListener('click', () => passDialog.close());
  $('cloudPasswordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const first = $('cloudNewPassword').value;
    const second = $('cloudConfirmPassword').value;
    if (first.length < 12 || first !== second) {
      $('cloudPassFeedback').textContent = 'Enter matching passwords of at least 12 characters.';
      return;
    }
    $('cloudPassFeedback').textContent = 'Updating…';
    const {error} = await client.auth.updateUser({password:first});
    if (error) {
      $('cloudPassFeedback').textContent = safeError(error);
      return;
    }
    $('cloudNewPassword').value = '';
    $('cloudConfirmPassword').value = '';
    passDialog.close();
    display('Password updated', 'success');
  });
  $('cloudSignOut').addEventListener('click', async () => {
    if (dirty && !confirm('There are unsynced local edits. Sign out anyway?')) return;
    await client.auth.signOut();
    await startSession(null);
  });
  $('cloudRefresh').addEventListener('click', async () => {
    if (dirty) {setConflict('The browser has edits that were not saved to the group.');return;}
    await fetchRemote({force:true,manual:true});
  });
  initializeButton.addEventListener('click', () => void initializeShared());
  $('cloudUseShared').addEventListener('click', () => void resolveConflict('reload'));
  $('cloudKeepMine').addEventListener('click', () => void resolveConflict('overwrite'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && ready && !dirty && !saving) void fetchRemote();
  });
  client.auth.onAuthStateChange((event, currentSession) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
      if (currentSession?.user?.id !== session?.user?.id) {
        setTimeout(() => void startSession(currentSession), 0);
      }
    }
  });
  client.auth.getSession().then(({data,error}) => {
    if (error) display('Auth error: ' + safeError(error), 'error');
    else void startSession(data.session);
  });
})();