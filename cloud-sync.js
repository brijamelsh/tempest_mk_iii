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
  async function getServerRecord() {return (await request('read',{token})).record;}
  async function fetchRemote(options={}) {
    if (!token || saving) return;
    if (dirty && !options.force) return;
    try {
      const data = await getServerRecord();
      const rev = Number(data.revision);
      if (!Number.isSafeInteger(rev)) throw new Error('Unexpected shared revision');
      if (revision !== null && rev === revision && !options.force) return;
      if (options.manual && dirty) {setConflict('This browser has unsaved changes');return;}
      if (!options.force && isEditing()) return;
      if (!normalizeDoc(data.document)) {
        revision=rev; syncedDoc=null;ready=false;dirty=false;
        display('Shared record not initialized','warn');
        setButtons();
        return;
      }
      applyRemote(data.document);
      revision=rev;
      syncedDoc=clone(data.document);
      ready=true;dirty=false;blocked=false;
      display('Shared · synced '+new Date(data.updated_at).toLocaleTimeString(),'success');
      setButtons();
    } catch (err) {
      display('Shared record unavailable: '+safeError(err),'error');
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
      if (!token || blocked || saving) return;
      if (!ready) {if(revision!==null) await fetchRemote();return;}
      if (dirty) {await pushChanges();return;}
      if (document.visibilityState !== 'visible') return;
      if (Date.now()-lastPollAt<every*.6) return;
      lastPollAt=Date.now();await fetchRemote();
    },every);
  }
  function clearSession() {
    stopWatch();clearTimeout(debounceId);
    token=null;profile=null;ready=false;revision=null;syncedDoc=null;
    dirty=false;saving=false;blocked=false;
    try {localStorage.removeItem(TOKEN_KEY);}catch(_){}
    setButtons();
  }
  async function startSession(nextToken,knownProfile=null) {
    stopWatch();
    token=nextToken;
    profile=knownProfile;
    ready=false;revision=null;syncedDoc=null;dirty=false;saving=false;blocked=false;
    setButtons();
    if (!token) {display('Local save · sign in to share','warn');return;}
    display('Checking crew access…','warn');
    try {
      if (!profile) profile=await request('whoami',{token});
      setButtons();await fetchRemote({force:true});watchShared();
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
    clearSession();display('Signed out · local save only','warn');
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
    if (document.visibilityState==='visible'&&ready&&!dirty&&!saving) void fetchRemote();
  });
  const stored=(()=>{try{return localStorage.getItem(TOKEN_KEY);}catch(_){return null;}})();
  if(stored) void startSession(stored);
  else display('Local save · enter your crew username and password','warn');
})();