/* Scanner Logger — app.js
  - Буфер до Enter
  - Состояния: idle → box_open → items → box_closed
  - IndexedDB для локального хранения
  - Очередь и синхронизация на сервер (Google Apps Script или ваш API)
*/
(() => {
  // ---------- Small helpers
  const $ = sel => document.querySelector(sel);
  const elStatus = $('#status');
  const elTag = $('#tag-state');
  const elLog = $('#log');
  const elScan = $('#scan-input');
  const elOp = $('#operator');
  const elClient = $('#client');
  const elBox = $('#box');
  const btnOpen = $('#open-box');
  const btnClose = $('#close-box');
  const btnExport = $('#export-csv');
  const btnSync = $('#sync-now');
  const btnFocus = $('#focus');
  const btnInstall = $('#btn-install');
  const btnModeScanner = $('#mode-scanner');
  const btnModeManual = $('#mode-manual');
  const elManual = $('#manual-input');
  const elManualHint = $('#manual-hint');

  let buffer = '';
  let FOCUS_LOCK = false;
  let MANUAL_MODE = false;

  let state = 'IDLE'; // IDLE | BOX_OPEN
  let deferredPrompt = null;
  let lastBeep = null;
  const BEEP_OK = new Audio();
  BEEP_OK.src = URL.createObjectURL(new Blob([new Uint8Array([
    // tiny beep wav header + data (800Hz, 120ms) — generated
  ])], { type: 'audio/wav' })); // Fallback: we'll use navigator.vibrate

  // ---------- Install prompt (PWA)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    btnInstall.style.display = 'inline-block';
    elStatus.textContent = 'Можно установить как приложение'; elStatus.className='ok';
  });
  btnInstall.addEventListener('click', async () => {
    lockFocus(2000);
    if (!deferredPrompt){
      // Fallback: suggest using Chrome menu
      elStatus.textContent = 'Установка недоступна: откройте меню Chrome → «Установить приложение»';
      elStatus.className = 'err';
      return;
    }
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice && choice.outcome === 'accepted'){
      elStatus.textContent = 'Установка запущена…'; elStatus.className='ok';
    } else {
      elStatus.textContent = 'Установка отменена'; elStatus.className='err';
    }
    deferredPrompt = null;
    btnInstall.style.display = 'none';
  });

  // ---------- Persist operator/client between sessions
  elOp.value = localStorage.getItem('op') || '';
  elClient.value = localStorage.getItem('client') || '';
  elOp.addEventListener('change', () => localStorage.setItem('op', elOp.value.trim()));
  elClient.addEventListener('change', () => localStorage.setItem('client', elClient.value.trim()));

  // ---------- Focus handling
  function ensureFocus(){ if(document.activeElement !== elScan) elScan.focus(); }
  btnFocus.addEventListener('click', ensureFocus);
  setInterval(()=>{ if(!FOCUS_LOCK && !MANUAL_MODE) ensureFocus(); }, 800);
  // lock focus briefly when user taps UI controls, so keyboard не выпрыгивает
  function lockFocus(ms=1500){ FOCUS_LOCK = true; setTimeout(()=>FOCUS_LOCK=false, ms); }
  document.addEventListener('mousedown', ()=>lockFocus());
  document.addEventListener('touchstart', ()=>lockFocus());
  btnFocus.addEventListener('click', ()=>lockFocus());

  function setManualMode(on){
    MANUAL_MODE = !!on;
    if(MANUAL_MODE){
      btnModeScanner.classList.remove('primary');
      btnModeManual.classList.add('primary');
      elManual.style.display = '';
      elManualHint.style.display = '';
      elManual.focus();
    }else{
      btnModeManual.classList.remove('primary');
      btnModeScanner.classList.add('primary');
      elManual.style.display = 'none';
      elManualHint.style.display = 'none';
      ensureFocus();
    }
  }
  btnModeScanner.addEventListener('click', ()=>{ setManualMode(false); lockFocus(); });
  btnModeManual.addEventListener('click', ()=>{ setManualMode(true); lockFocus(); });

  // ---------- IndexedDB
  const DB_NAME = 'scannerlogger';
  const STORE = 'events';
  let db;
  const openDB = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const store = db.createObjectStore(STORE, { keyPath: 'uuid' });
      store.createIndex('synced', 'synced', { unique: false });
      store.createIndex('ts', 'ts', { unique: false });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  async function putEvent(rec){
    if(!db) db = await openDB();
    return new Promise((resolve,reject)=>{
      const tx = db.transaction(STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore(STORE).put(rec);
    });
  }

  async function getUnsynced(limit=200){
    if(!db) db = await openDB();
    return new Promise((resolve,reject)=>{
      const tx = db.transaction(STORE, 'readonly');
      const idx = tx.objectStore(STORE).index('synced');
      const req = idx.getAll(IDBKeyRange.only(false));
      req.onsuccess = () => resolve(req.result.slice(0,limit));
      req.onerror = () => reject(req.error);
    });
  }

  async function markSynced(uuids){
    if(!db) db = await openDB();
    return new Promise((resolve,reject)=>{
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      uuids.forEach(u=>{
        const getReq = store.get(u);
        getReq.onsuccess = () => {
          const rec = getReq.result;
          if(rec){ rec.synced = true; rec.syncedAt = new Date().toISOString(); store.put(rec); }
        };
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------- Render
  function renderEventLine(rec, cls=''){
    const div = document.createElement('div');
    div.className = 'item ' + cls;
    const meta = `${rec.ts} • ${rec.operator||'-'} • ${rec.client||'-'} • ${rec.box||'-'}`;
    const body = (rec.type==='item') ? rec.code : `${rec.type}` + (rec.code?` (${rec.code})`:'');
    div.textContent = `${meta} • ${body}`;
    elLog.prepend(div);
  }

  function setState(newState){
    state = newState;
    elTag.textContent = state;
    elTag.style.background = (state==='BOX_OPEN') ? '#22c55e' : '#0ea5e9';
    elTag.style.color = '#00131f';
  }

  function okFeedback(){
    try{ if(navigator.vibrate) navigator.vibrate(50); }catch{}
    elStatus.textContent = 'OK: записано локально';
    elStatus.className = 'ok';
  }

  function errFeedback(msg){
    elStatus.textContent = 'Ошибка: ' + msg;
    elStatus.className = 'err';
  }

  // ---------- UUID
  function uuid(){
    return Date.now().toString(36) + Math.random().toString(36).slice(2,10);
  }

  // ---------- Sync (configure your endpoint here)
  const CONFIG = {
    SYNC_URL: localStorage.getItem('sync_url') || '' // e.g. your Google Apps Script WebApp URL
  };
  // Allow quick config via prompt (tap logo 5 times)
  let tapCount = 0;
  document.querySelector('header h1').addEventListener('click', ()=>{
    tapCount++;
    if(tapCount>=5){
      const url = prompt('SYNC URL (Google Apps Script / API):', CONFIG.SYNC_URL);
      if(url!==null){
        CONFIG.SYNC_URL = url.trim();
        localStorage.setItem('sync_url', CONFIG.SYNC_URL);
        alert('Сохранено.');
      }
      tapCount=0;
    }
  });

  async function syncNow(){
    try{
      if(!CONFIG.SYNC_URL){ errFeedback('SYNC_URL не задан'); return; }
      const items = await getUnsynced(500);
      if(items.length===0){ elStatus.textContent = 'Синхронизация: нет новых записей'; elStatus.className='ok'; return; }
      elStatus.textContent = `Синхронизация: отправка ${items.length}...`;
      const res = await fetch(CONFIG.SYNC_URL, {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ events: items })
      });
      if(!res.ok) throw new Error('HTTP '+res.status);
      const data = await res.json().catch(()=>({ok:true,count:items.length}));
      const uuids = items.map(r=>r.uuid);
      await markSynced(uuids);
      elStatus.textContent = `Синхронизация: ok (${uuids.length})`;
      elStatus.className='ok';
    }catch(e){
      errFeedback(e.message||'sync failed');
    }
  }

  btnSync.addEventListener('click', syncNow);
  window.addEventListener('online', () => { setTimeout(syncNow, 500); });

  // ---------- Export CSV
  btnExport.addEventListener('click', async ()=>{
    if(!db) db = await openDB();
    const all = await new Promise((resolve,reject)=>{
      const tx = db.transaction(STORE,'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = ()=> resolve(req.result);
      req.onerror = ()=> reject(req.error);
    });
    if(all.length===0){ alert('Пока нет записей'); return; }
    const keys = ["uuid","ts","type","operator","client","box","code","synced","syncedAt"];
    const lines = [keys.join(',')];
    for(const r of all){
      lines.push(keys.map(k=>`"${String(r[k]??'').replace(/"/g,'""')}"`).join(','));
    }
    const blob = new Blob([lines.join('\n')], {type:'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'scanner_log.csv'; a.click();
    URL.revokeObjectURL(url);
  });

  // ---------- Open/Close box buttons (manual)
  btnOpen.addEventListener('click', async ()=>{
    const id = elBox.value.trim();
    if(!id){ errFeedback('Укажите ID короба или отсканируйте'); return; }
    await putEvent({uuid:uuid(), ts:new Date().toISOString(), type:'open_box', operator:elOp.value.trim(), client:elClient.value.trim(), box:id, code:id, synced:false});
    setState('BOX_OPEN'); okFeedback(); renderEventLine({ts:new Date().toISOString(), operator:elOp.value, client:elClient.value, box:id, type:'open_box', code:id}, 'ok');
  });
  btnClose.addEventListener('click', async ()=>{
    const id = elBox.value.trim();
    await putEvent({uuid:uuid(), ts:new Date().toISOString(), type:'close_box', operator:elOp.value.trim(), client:elClient.value.trim(), box:id, code:'close', synced:false});
    setState('IDLE'); elBox.value=''; okFeedback(); renderEventLine({ts:new Date().toISOString(), operator:elOp.value, client:elClient.value, box:id, type:'close_box', code:'close'}, 'ok');
  });

  // ---------- Scanner input (buffer until Enter)
  
  async function processCode(input){
    const code = (input||'').trim();
    if(!code) return;
    const now = new Date().toISOString();
    const maybeBox = /^((box|b)[:\-])/i.test(code);
    if(maybeBox || (state!=='BOX_OPEN' && !elBox.value)){
      const boxId = code;
      elBox.value = boxId;
      await putEvent({uuid:uuid(), ts:now, type:'open_box', operator:elOp.value.trim(), client:elClient.value.trim(), box:boxId, code:boxId, synced:false});
      setState('BOX_OPEN'); okFeedback();
      renderEventLine({ts:now, operator:elOp.value, client:elClient.value, box:boxId, type:'open_box', code:boxId}, 'ok');
    } else if (/^(close(box)?|cb)$/i.test(code)){
      const boxId = elBox.value.trim();
      await putEvent({uuid:uuid(), ts:now, type:'close_box', operator:elOp.value.trim(), client:elClient.value.trim(), box:boxId, code:'close', synced:false});
      setState('IDLE'); elBox.value=''; okFeedback();
      renderEventLine({ts:now, operator:elOp.value, client:elClient.value, box:boxId, type:'close_box', code:'close'}, 'ok');
    } else {
      const rec = {uuid:uuid(), ts:now, type:'item', operator:elOp.value.trim(), client:elClient.value.trim(), box:elBox.value.trim() || 'UNASSIGNED', code, synced:false};
      await putEvent(rec);
      okFeedback(); renderEventLine(rec, 'ok');
    }
  }

  elScan.addEventListener('keydown', async (e)=>{
    if(e.key === 'Enter'){
      const code = buffer.trim();
      buffer = '';
      await processCode(code);
      e.preventDefault();
    } else if(e.key.length === 1){
      buffer += e.key;
    } else if(e.key === 'Backspace'){
      buffer = buffer.slice(0,-1);
    }
  });

  // Manual input handler
  elManual.addEventListener('keydown', async (e)=>{
    if(e.key === 'Enter'){
      await processCode(elManual.value);
      elManual.value = '';
      e.preventDefault();
    }
  });

  // ---------- Service worker registration

  if('serviceWorker' in navigator){
    window.addEventListener('load', ()=>{
      navigator.serviceWorker.register('./sw.js').catch(()=>{});
    });
  }

  // Start
  setState('IDLE');
  setManualMode(false);
  ensureFocus();
})();
  // Confirm when installed
  window.addEventListener('appinstalled', () => {
    elStatus.textContent = 'Приложение установлено ✅'; elStatus.className='ok';
  });
