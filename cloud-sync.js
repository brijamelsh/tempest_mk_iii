/* Tempest Mk III shared expedition record — username/password login.
   Passwords and privileged Supabase keys never appear in this file. */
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
  const usernameField = $('cloudUsername');
  const passwordField = $('cloudPassword');
  const app = window.TempestApp;
  const endpoint = String(cfg.url || '').replace(/\/$/, '') + '/functions/v1/tempest-crew-auth';
  const readEndpoint = String(cfg.url || '').replace(/\/$/, '') + '/rest/v1/tempest_ship_state?select=document%2Crevision%2Cupdated_at&id=eq.1';
  const realtime = configured && window.supabase?.createClient
    ? window.supabase.createClient(cfg.url.replace(/\/$/, ''), cfg.publishableKey,
      {auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}})
    : null;
  const TOKEN_KEY = 'tempest-mk3-crew-session';
  const clone = obj => JSON.parse(JSON.stringify(obj));
  const serialize = obj => JSON.stringify(obj);
  const safeError = err => String(err?.message || err || 'Unexpected error').slice(0, 200);

  let token = null;
  let profile = null;
  let ready = false;
  let revision = null;
  let syncedDoc = null;
  let dirty = false;
  let saving = false;
  let blocked = false;
  let applyingRemote = false;
  let debounceId = null;
  let pollingId = null;
  let lastPollAt = 0;
  let realtimeChannel = null;
  let refreshing = false;
  let queuedRefresh = false;
  let liveSubscribed = false;

  function display(message, tone='neutral') {
    status.textContent = message;
    status.dataset.tone = tone;
    if (badge) {
      badge.textContent = message.length > 29 ? message.slice(0,27)+'…' : message;
      badge.classList.toggle('off', tone === 'error' || tone === 'warn');
      badge.title = message;
    }
  }
  function setButtons() {
    signIn.hidden = !!token || !configured;
    sessionButtons.hidden = !token;
    $('cloudUser').textContent = profile ? profile.username+' · '+(profile.role === 'admin' ? 'Admin' : 'User') : '';
    initializeButton.hidden = !(token && profile?.role === 'admin' && !ready && revision !== null && syncedDoc === null);
    $('cloudKeepMine').hidden = profile?.role !== 'admin';
    conflictBox.hidden = !blocked;
    applyReadOnlyMode();
  }

  // Anonymous guests can inspect the full manifest and sort/filter it, but cannot alter ship state.
  const allowedGuestControls = new Set(['crewSearch','teamFilter','statusFilter','crewSortField','crewSortDirection']);
  function applyReadOnlyMode() {
    const controls = document.querySelectorAll(
      '#ship button, #ship input, #ship select, #ship textarea,'+
      '#modules button, #modules input, #modules select, #modules textarea,'+
      '#crew button, #crew input, #crew select, #crew textarea,'+
      '#supplies button, #supplies input, #supplies select, #supplies textarea,'+
      '#log button, #log input, #log select, #log textarea'
    );
    for(const el of controls) {
      const guestAllowed = allowedGuestControls.has(el.id)
        || el.matches('[data-sort-field],.crew-expand')
        || !!el.closest('.crew-expand');
      if (!token && !guestAllowed && !el.disabled) {
        el.disabled = true;
        el.dataset.tempestGuestLocked = '1';
      } else if (token && el.dataset.tempestGuestLocked === '1') {
        el.disabled = false;
        delete el.dataset.tempestGuestLocked;
      }
    }
    const importButton = $('import');
    if (importButton) {
      if(!token && !importButton.disabled) {importButton.disabled=true;importButton.dataset.tempestGuestLocked='1';}
      if(token && importButton.dataset.tempestGuestLocked==='1') {
        importButton.disabled=false;delete importButton.dataset.tempestGuestLocked;
      }
    }
    document.body.classList.toggle('tempest-viewer', !token);
  }
  async function request(action, params={}) {
    const response = await fetch(endpoint, {
      method:'POST', cache:'no-store',
      headers:{'Content-Type':'application/json','apikey':cfg.publishableKey},
      body:JSON.stringify({action,...params})
    });
    let body;
    try {body = await response.json();} catch {body = {};} 
    if (!response.ok) {
      const error = new Error(String(body.error || 'Server unavailable'));
      error.status = response.status;
      if (response.status === 401 && action !== 'login') {
        clearSession();
        display('Session expired · sign in again','warn');
      }
      throw error;
    }
    return body;
  }
  function isEditing() {
    const el = document.activeElement;
    return el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el !== usernameField && el !== passwordField;
  }
  function normalizeDoc(document) {
    return document && typeof document === 'object' && !Array.isArray(document) && document.version === 1 ? document : null;
  }
  function capture() {return clone(app.getState());}
  function applyRemote(document) {
    const parsed = normalizeDoc(document);
    if (!parsed) throw new Error('This shared record is incompatible with the current ship sheet');
    applyingRemote = true;
    try {
      const previous = capture();
      if (serialize(previous) !== serialize(parsed)) {
        try {localStorage.setItem('tempest-mk3-pre-cloud-backup', JSON.stringify({savedAt:new Date().toISOString(),document:previous}));} catch (_) {}
      }
      app.setState(clone(parsed));
    } finally {applyingRemote = false;}
  }
  function onLocalChange() {
    if (!token || !ready || applyingRemote) return;
    const now = serialize(capture());
    if (syncedDoc && serialize(syncedDoc) === now && !dirty) return;
    dirty = true;
    if (blocked) return;
    display('Unsaved group changes · syncing…','warn');
    clearTimeout(debounceId);
    debounceId = setTimeout(() => {void pushChanges();},800);
  }
  async function getServerRecord() {
    const response = await fetch(readEndpoint,{
      method:'GET',cache:'no-store',
      headers:{'apikey':cfg.publishableKey,'Accept':'application/json'}
    });
    if (!response.ok) throw new Error('Public ship record unavailable ('+response.status+')');
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error('Shared ship record missing');
    return rows[0];
  }
  async function fetchRemote(options={}) {
    if (saving) {queuedRefresh=true;return;}
    if (refreshing) {queuedRefresh=true;return;}
    refreshing=true;
    try {
      const data = await getServerRecord();
      const rev = Number(data.revision);
      if (!Number.isSafeInteger(rev)) throw new Error('Unexpected shared revision');
      if (revision !== null && rev === revision && !options.force) return;
      // Never discard a crew member's unsaved edits because another update arrived.
      if (dirty) {
        if (revision !== null && rev !== revision) setConflict('The live ship record changed during your edit');
        return;
      }
      if (token && !options.force && isEditing()) return;
      if (!normalizeDoc(data.document)) {
        revision=rev;syncedDoc=null;ready=false;dirty=false;
        display(token?'Shared record not initialized · Admin can create it':'Public view · waiting for crew to initialize','warn');
        setButtons();
        return;
      }
      applyRemote(data.document);
      revision=rev;
      syncedDoc=clone(data.document);
      ready=true;dirty=false;blocked=false;
      const clock = new Date(data.updated_at).toLocaleTimeString();
      display(token?'Live · synced '+clock:'Live public view · updated '+clock,'success');
      setButtons();
    } catch (err) {
      display('Unable to load current ship status: '+safeError(err),'error');
    } finally {
      refreshing=false;
      if (queuedRefresh && !dirty && !saving) {
        queuedRefresh=false;
        // Coalesce bursts of Realtime messages into one additional request.
        setTimeout(()=>{void fetchRemote();},400);
      }
    }
  }
  function setConflict(message) {
    dirty=true;blocked=true;clearTimeout(debounceId);
    $('cloudConflictText').textContent=message+' Another player may have saved changes. Export a backup before resolving.';
    display('Save conflict · review changes','error');
    setButtons();
  }
  async function pushChanges() {
    if (!token || !ready || !dirty || blocked || saving || revision === null) return;
    saving=true;clearTimeout(debounceId);
    const snapshot=capture(); const expected=revision;
    display('Saving to group…','warn');
    try {
      const saved = await request('write',{token,expectedRevision:expected,document:snapshot});
      const next = Number(saved.revision);
      if (!Number.isSafeInteger(next)) throw new Error('No revision returned');
      revision=next;syncedDoc=clone(snapshot);
      dirty=serialize(capture()) !== serialize(snapshot);
      display(dirty?'New changes pending…':'Saved to shared campaign',dirty?'warn':'success');
    } catch(err) {
      if (err.status===409 || /stale_revision/i.test(safeError(err))) {
        setConflict('The group record changed before your save completed');return;
      }
      display('Saved locally · group sync failed: '+safeError(err),'error');
    } finally {
      saving=false;
      if (queuedRefresh && !dirty && !blocked) {
        queuedRefresh=false;
        void fetchRemote();
      }
      if (dirty && !blocked && token) {clearTimeout(debounceId);debounceId=setTimeout(()=>{void pushChanges();},3500);}
    }
  }
  async function initializeShared() {
    if (!token || profile?.role !== 'admin' || revision === null || ready) return;
    if (!confirm('Create the first shared campaign record using the current ship sheet on THIS device? All signed-in crew will see these values.')) return;
    ready=true;dirty=true;initializeButton.hidden=true;
    await pushChanges();
  }
  async function resolveConflict(mode) {
    if (!token) return;
    if (mode==='reload') {
      if (!confirm('Discard unsaved changes on this device and load the group record? Export a backup first if needed.')) return;
      blocked=false;dirty=false;revision=null;await fetchRemote({force:true});return;
    }
    if (mode==='overwrite' && profile?.role==='admin') {
      if (!confirm('Replace the newest group record with this device\'s values? Other players\' changes could be lost.')) return;
      try {const data=await getServerRecord();revision=Number(data.revision);blocked=false;dirty=true;await pushChanges();}
      catch(err) {blocked=true;display('Could not retry: '+safeError(err),'error');setButtons();}
    }
  }
  function stopWatch() {clearInterval(pollingId);pollingId=null;}
  function watchShared() {
    stopWatch();
    const every=Math.max(3000,Number(cfg.pollIntervalMs)||6000);
    pollingId=setInterval(async ()=> {
      if (saving || refreshing || blocked) return;
      if (dirty && token) {await pushChanges();return;}
      if (document.visibilityState !== 'visible') return;
      if (Date.now()-lastPollAt<every*.65) return;
      lastPollAt=Date.now();
      await fetchRemote();
    },every);
  }
  function subscribeRealtime() {
    if (!realtime) {
      if (!token) display('Public view · auto-checking every 6 seconds','warn');
      return;
    }
    if (realtimeChannel) return;
    realtimeChannel = realtime.channel('tempest-mk3-live-ship')
      .on('postgres_changes',{
        event:'UPDATE',schema:'public',table:'tempest_ship_state',filter:'id=eq.1'
      },payload=>{
        const incoming=Number(payload?.new?.revision);
        if (Number.isSafeInteger(incoming) && revision!==null && incoming<=revision) return;
        // The authoritative document comes from the read API, not the event payload.
        if (dirty && !saving) {
          setConflict('The live ship record changed while you were editing');
          return;
        }
        if (saving) {queuedRefresh=true;return;}
        void fetchRemote();
      })
      .subscribe(status=>{
        liveSubscribed=status==='SUBSCRIBED';
        if (status==='SUBSCRIBED' && !dirty && ready)
          display(token?'Live synchronization connected':'Live public viewing connected','success');
        if ((status==='CHANNEL_ERROR'||status==='TIMED_OUT') && !dirty)
          display('Live connection interrupted · automatic refresh continues','warn');
      });
  }
  function clearSession() {
    clearTimeout(debounceId);
    token=null;profile=null;ready=false;revision=null;syncedDoc=null;
    dirty=false;saving=false;blocked=false;
    try {localStorage.removeItem(TOKEN_KEY);}catch(_){}
    setButtons();
    void fetchRemote({force:true});
  }
  async function startSession(nextToken,knownProfile=null) {
    token=nextToken;
    profile=knownProfile;
    ready=false;revision=null;syncedDoc=null;dirty=false;saving=false;blocked=false;
    setButtons();
    if (!token) {display('Public live view · sign in to edit','success');return;}
    display('Checking crew access…','warn');
    try {
      if (!profile) profile=await request('whoami',{token});
      setButtons();await fetchRemote({force:true});
    } catch(err) {
      clearSession();display('Sign-in needed: '+safeError(err),'warn');
    }
  }
  const api=window.TempestCloud={get applyingRemote(){return applyingRemote;},changed:onLocalChange,get connected(){return !!token&&ready;},get dirty(){return dirty;}};
  if (!app) {display('Local only · sheet interface unavailable','error');return;}
  if (!configured) {display('Cloud not configured · local save active','warn');signIn.hidden=true;sessionButtons.hidden=true;return;}
  setButtons();
  $('cloudLoginForm').addEventListener('submit',async e=> {
    e.preventDefault();
    const username=usernameField.value.trim();
    const password=passwordField.value;
    if (!username || !password) return;
    display('Signing in…','warn');
    try {
      const result=await request('login',{username,password});
      passwordField.value='';
      try {localStorage.setItem(TOKEN_KEY,result.token);}catch(_){}
      await startSession(result.token,{username:result.username,role:result.role});
    } catch(err) {
      passwordField.value='';
      display('Sign-in failed: '+safeError(err),'error');
    }
  });
  $('cloudSignOut').addEventListener('click',async ()=> {
    if (dirty && !confirm('Unsaved local changes remain. Sign out anyway?')) return;
    const oldToken=token;
    clearSession();display('Signed out · public live view','success');
    if (oldToken) {try{await request('logout',{token:oldToken});}catch(_){}}
  });
  $('cloudRefresh').addEventListener('click',async ()=> {
    if (dirty) {setConflict('There are unsaved changes on this device');return;}
    await fetchRemote({force:true,manual:true});
  });
  initializeButton.addEventListener('click',()=>void initializeShared());
  $('cloudUseShared').addEventListener('click',()=>void resolveConflict('reload'));
  $('cloudKeepMine').addEventListener('click',()=>void resolveConflict('overwrite'));
  document.addEventListener('visibilitychange',()=> {
    if (document.visibilityState==='visible'&&!dirty&&!saving) void fetchRemote();
  });
  // Make newly rendered crew rows and module controls read-only for guests.
  const readonlyObserver = new MutationObserver(()=>applyReadOnlyMode());
  const root=document.querySelector('main.main');
  if(root) readonlyObserver.observe(root,{subtree:true,childList:true});
  watchShared();
  subscribeRealtime();
  const stored=(()=>{try{return localStorage.getItem(TOKEN_KEY);}catch(_){return null;}})();
  if(stored) void startSession(stored);
  else {
    display('Public live view · sign in to edit','success');
    void fetchRemote({force:true});
  }
})();