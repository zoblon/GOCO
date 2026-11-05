'use strict';
// Daily workflow shares the exact reconciliation/planning rules with the local server.
const WF=GOCO_SYNC_CORE;
const workflow={generation:0,loadedKey:null,raw:[],plan:null,reconciled:null,projectsKey:null,projectsAt:0,mocoFresh:false,calendarFresh:false,aiInflight:new Map(),mocoOpen:false,notice:''};
function readStore(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}}
function isStorageQuota(e){return e?.name==='QuotaExceededError'||e?.name==='NS_ERROR_DOM_QUOTA_REACHED';}
function writeStore(key,value){const text=JSON.stringify(value);try{localStorage.setItem(key,text);}catch(e){if(!isStorageQuota(e)||key==='goco-ai-cache')throw e;localStorage.removeItem('goco-ai-cache');localStorage.setItem(key,text);}}
async function compactAiKey(key){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));return 'v2:'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');}
function persistAiCache(cache){
  const now=Date.now();let rows=Object.entries(cache).filter(([,v])=>v&&Number.isFinite(v.at)&&now-v.at<(v.match?30*86400000:3600000)).sort((a,b)=>b[1].at-a[1].at).slice(0,500);
  while(true){const text=JSON.stringify(Object.fromEntries(rows));if(text.length<=262144){try{localStorage.setItem('goco-ai-cache',text);return;}catch(e){if(!isStorageQuota(e))throw e;localStorage.removeItem('goco-ai-cache');if(!rows.length)return;}}rows=rows.slice(0,Math.floor(rows.length/2));}
}
async function loadAiCache(){
  const raw=readStore('goco-ai-cache',{}),cache={};
  for(const [key,value] of Object.entries(raw&&typeof raw==='object'?raw:{})){if(!value||!Number.isFinite(value.at)||Date.now()-value.at>=(value.match?30*86400000:3600000))continue;const compact=/^v2:[a-f0-9]{64}$/.test(key)?key:await compactAiKey(key);if(!cache[compact]||cache[compact].at<value.at)cache[compact]=value;}
  persistAiCache(cache);return cache;
}
function workflowCtx(){const s=state.settings||{};return {account:s.mocoSubdomain,userId:s.mocoUserId,date:formatDate(state.currentDate),calendarId:s.calendarId||'calendar-1'};}
function dayKey(){return WF.ctxKey(workflowCtx());}
function accountKey(){const c=workflowCtx();return c.account+'|'+c.userId;}
function ledgerV2(){const old=readStore('goco-sync-ledger',{});return old.version===2?old:{version:2,entries:[],allocations:[],legacy:old};}
function dayDraft(){return readStore('goco-drafts',{})[dayKey()]||{entries:{}};}
function saveDraft(){if(workflow.loadedKey!==dayKey())return;const all=readStore('goco-drafts',{}),d=all[dayKey()]||{entries:{}};for(const e of state.entries){d.entries[e.sourceKey]={description:e.description,isSelected:e.isSelected,isHidden:e.isHidden,projectId:e.projectId,taskId:e.taskId,projectName:e.projectName,taskName:e.taskName,customerName:e.customerName,decision:e.decision,aiSuggested:!!(e.aiSuggested&&e.projectId&&e.taskId)};}all[dayKey()]=d;writeStore('goco-drafts',all);}
function planningInputs(){return {calendarEntries:workflow.raw,drafts:dayDraft().entries,ledger:ledgerV2()};}
function migrateLegacyLedger(){const ctx=workflowCtx(),ledger=ledgerV2(),legacy=ledger.legacy?.[ctx.date];if(!legacy||typeof legacy!=='object')return;let changed=false;const drafts=dayDraft().entries;for(const raw of workflow.raw){const activityId=legacy[raw.key];if(activityId===undefined||ledger.entries.some(r=>WF.recordContext(r,ctx)&&r.sourceKey===raw.sourceKey))continue;const merged={...raw,...drafts[raw.sourceKey]},activity=state.mocoActivities.find(a=>String(a.id)===String(activityId));if(!activity||!WF.inContext(activity,ctx)||WF.pair(activity)!==WF.pair(merged)||WF.secondsOf(activity)!==merged.totalSeconds||WF.norm(activity.description)!==WF.norm(merged.description))continue;ledger.entries.push({...ctx,kind:'calendar',sourceKey:raw.sourceKey,projectId:merged.projectId,taskId:merged.taskId,seconds:merged.totalSeconds,description:merged.description,activityId:activity.id,sourceFingerprint:WF.sourceSignature(merged)});changed=true;}if(changed)writeStore('goco-sync-ledger',ledger);}
function reconcileLocal(){if(workflow.loadedKey!==dayKey())return;migrateLegacyLedger();const pending=new Map(state.entries.filter(e=>e.aiPending&&e.aiGeneration===workflow.generation).map(e=>[e.sourceKey,e.aiGeneration]));const inputs=planningInputs();const r=WF.reconcileDay({...inputs,ctx:workflowCtx(),activities:state.mocoActivities});for(const e of r.entries){e.aiPending=pending.has(e.sourceKey)&&!e.projectId&&!e.isSynced&&!e.isHidden&&e.isSelected;e.aiGeneration=e.aiPending?pending.get(e.sourceKey):undefined;e.aiSuggested=!!(e.aiSuggested&&e.projectId&&e.taskId);}workflow.reconciled=r;state.entries=r.entries;workflow.plan=WF.buildBookingPlan({...inputs,ctx:workflowCtx(),entries:r.entries,activities:state.mocoActivities,projects:state.projects});}
async function localRequest(path,{method='GET',body,settings=state.settings,credentials}={}){const u=new URL('/api'+path,location.origin),headers={};if(u.pathname.startsWith('/api/moco/')){headers['X-Moco-Account']=credentials?.account||u.searchParams.get('subdomain')||settings?.mocoSubdomain||state.mocoSubdomain;headers['X-Moco-Key']=credentials?.key||u.searchParams.get('apiKey')||settings?.mocoApiKey||state.mocoApiKey;const uid=credentials&&Object.prototype.hasOwnProperty.call(credentials,'userId')?credentials.userId:(u.searchParams.get('userId')||settings?.mocoUserId);if(uid)headers['X-Moco-User']=String(uid);const authId=credentials?.authenticatedUserId||settings?.mocoAuthenticatedUserId;if(authId)headers['X-Moco-Auth-User']=String(authId);u.searchParams.delete('subdomain');u.searchParams.delete('apiKey');u.searchParams.delete('userId');}if(body!==undefined)headers['Content-Type']='application/json';const r=await fetch(u.pathname+u.search,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok||data.error)throw new Error(data.error||'Anfrage fehlgeschlagen ('+r.status+').');return data;}
apiGet=path=>localRequest(path);
apiPost=async(path,body)=>{try{return {ok:true,data:await localRequest(path,{method:'POST',body})};}catch(e){return {ok:false,data:{error:e.message}};}};
// Reuse the cached list only while it is non-empty: saving the settings clears state.projects and must trigger a reload.
async function projectsFor(s,force=false){const key=s.mocoSubdomain+'|'+s.mocoUserId;if(!force&&state.projects.length&&workflow.projectsKey===key&&Date.now()-workflow.projectsAt<900000)return state.projects;return localRequest('/moco/projects'+(force?'?refresh=1':''),{settings:s});}
function groupsFromEvents(events,ctx,projects){const groups=new Map();for(const e of events){if(e.isAllDay||/\bpause\b/i.test(e.summary))continue;const key=WF.norm(e.summary);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(e);}return [...groups].map(([key,events])=>{const summary=events[0].summary,totalMinutes=events.reduce((s,e)=>s+e.durationMinutes,0),sourceKey=events.map(e=>WF.stableSourceKey({...e,calendarId:ctx.calendarId})).sort().join('||');let mapping=findMapping(summary);if(mapping&&!projects.some(p=>p.id===mapping.projectId&&p.active!==false&&(p.tasks||[]).some(t=>t.id===mapping.taskId&&t.active!==false)))mapping=null;if(!mapping&&!state.settings.aiProvider)mapping=autoMatchProject(summary);return {key,sourceKey,summary,description:summary,events,start:events.map(e=>e.start).sort()[0],totalMinutes,totalSeconds:Math.round(totalMinutes*60),totalHours:totalMinutes/60,timeRanges:events.map(e=>formatTime(e.start)+' – '+formatTime(e.end)),projectId:null,taskId:null,projectName:'',taskName:'',customerName:'',...mapping,isSelected:true,isHidden:false,isSynced:false};});}
async function ensureMocoIdentity(s){if(s.mocoAuthenticatedUserId)return s;const session=await localRequest('/moco/session',{settings:s,credentials:{account:s.mocoSubdomain,key:s.mocoApiKey,userId:null}});const authId=session.user?.id??session.id;if(!authId)throw new Error('MOCO-Sitzung enthält keine Nutzer-ID.');const next={...s,mocoAuthenticatedUserId:authId};state.settings=saveSettings(next);return next;}
fetchDashboardData=async function(soft){if(state.syncing)return;saveDraft();const generation=++workflow.generation,ctx=workflowCtx(),key=WF.ctxKey(ctx);let s={...state.settings};const same=key===workflow.loadedKey;state.dataLoading=!same;workflow.mocoFresh=false;workflow.calendarFresh=false;state.error='';if(!same){state.entries=[];state.mocoActivities=[];workflow.raw=[];workflow.plan=null;}render();try{s=await ensureMocoIdentity(s);const [cal,activities,projects]=await Promise.all([localRequest('/calendar',{method:'POST',body:{url:s.icalUrl,date:ctx.date},settings:s}),localRequest('/moco/activities?date='+ctx.date,{settings:s}),projectsFor(s)]);if(generation!==workflow.generation||key!==dayKey())return;state.projects=projects;workflow.projectsKey=s.mocoSubdomain+'|'+s.mocoUserId;workflow.projectsAt=Date.now();workflow.raw=groupsFromEvents(cal.events||[],ctx,projects);workflow.loadedKey=key;state.mocoActivities=activities;workflow.mocoFresh=true;workflow.calendarFresh=true;state.mocoError=null;reconcileLocal();state.dataLoading=false;render();runAiMatching();}catch(e){if(generation!==workflow.generation||key!==dayKey())return;state.dataLoading=false;state.error='Daten konnten nicht aktualisiert werden: '+e.message;state.mocoError='Letzter Stand ist veraltet. Buchung bleibt gesperrt.';render();}};
window.refreshMocoDay=async function(){if(state.syncing)return;saveDraft();const generation=workflow.generation,ctx=workflowCtx(),s={...state.settings};workflow.mocoFresh=false;updateWorkflowUI();try{const activities=await localRequest('/moco/activities?date='+ctx.date,{settings:s});if(generation!==workflow.generation||WF.ctxKey(ctx)!==dayKey())return;state.mocoActivities=activities;workflow.mocoFresh=true;state.mocoError=null;reconcileLocal();workflow.notice='MOCO aktualisiert';renderStable();}catch(e){if(generation!==workflow.generation)return;state.mocoError=e.message;workflow.notice='MOCO-Stand veraltet: '+e.message;updateWorkflowUI();}};
window.hardReload=async function(){
  if(state.syncing||state.calendarRefreshing)return;
  saveDraft();
  const gen=workflow.generation,ctx=workflowCtx(),s={...state.settings};
  state.calendarRefreshing=true;state.calendarRefreshResult='';updateRefreshButtonInPlace();
  try{
    await localRequest('/cache/clear',{method:'POST',body:{}});
    const [cal,projects]=await Promise.all([
      localRequest('/calendar',{method:'POST',body:{url:s.icalUrl,date:ctx.date},settings:s}),
      projectsFor(s,true),
    ]);
    if(gen!==workflow.generation||WF.ctxKey(ctx)!==dayKey())return;
    // Preserve edits made while the requests were in flight.
    saveDraft();
    state.projects=projects;workflow.projectsKey=accountKey();workflow.projectsAt=Date.now();
    workflow.raw=groupsFromEvents(cal.events||[],ctx,projects);
    workflow.calendarFresh=true;reconcileLocal();state.error='';
    state.calendarRefreshResult='Aktualisiert';renderStable();runAiMatching();
  }catch(e){
    if(gen!==workflow.generation||WF.ctxKey(ctx)!==dayKey())return;
    workflow.calendarFresh=false;
    state.error='Kalender und Projekte konnten nicht aktualisiert werden: '+e.message;
    renderStable();
  }finally{
    state.calendarRefreshing=false;updateRefreshButtonInPlace();
    clearTimeout(state.calendarRefreshResetTimer);
    state.calendarRefreshResetTimer=setTimeout(()=>{state.calendarRefreshResult='';updateRefreshButtonInPlace();},3000);
  }
};
window.refreshProjects=async function(){if(state.syncing)return;const gen=workflow.generation,s={...state.settings};try{const projects=await projectsFor(s,true);if(gen!==workflow.generation)return;state.projects=projects;workflow.projectsAt=Date.now();workflow.projectsKey=accountKey();reconcileLocal();workflow.notice='Projekte aktualisiert';renderStable();}catch(e){workflow.notice=e.message;updateWorkflowUI();}};
function aiKey(e){return JSON.stringify([accountKey(),WF.norm(e.summary),state.projects.map(p=>[p.id,p.name,p.active,p.tasks]),getMappings(),String(state.settings?.aiExcludeTerms||'').trim().toLowerCase(),'prompt-3','gpt-6-luna']);}
runAiMatching=async function(){
  const s={...state.settings};if(!s.aiProvider||!s.aiApiKey||state.syncing)return;
  const gen=workflow.generation,cache=await loadAiCache();if(gen!==workflow.generation||state.syncing)return;
  const pending=state.entries.filter(e=>!e.aiPending&&!e.isSynced&&!e.isHidden&&e.isSelected&&!e.projectId&&!findMapping(e.summary));
  const keys=new Map(await Promise.all(pending.map(async e=>[e.sourceKey,await compactAiKey(aiKey(e))])));if(gen!==workflow.generation||state.syncing)return;
  const uncached=[];
  for(const old of pending){
    const e=state.entries.find(e=>e.sourceKey===old.sourceKey);
    if(!e||e.projectId||e.isSynced||e.isHidden||!e.isSelected||findMapping(e.summary))continue;
    const k=keys.get(e.sourceKey),hit=cache[k];if(hit&&Date.now()-hit.at<(hit.match?30*86400000:3600000)){
    const m=hit.match&&resolveProject(hit.match.projectId,hit.match.taskId);
    if(m){Object.assign(e,m,{aiSuggested:true,aiPending:false});updateAiEntryInPlace(e,state.entries.indexOf(e));continue;}
    if(!hit.match)continue;
  }uncached.push(e);}
  if(!uncached.length){saveDraft();reconcileLocal();updateWorkflowUI();return;}
  state.aiWarning='';updateAlertsInPlace();
  for(const e of uncached){e.aiPending=true;e.aiGeneration=gen;updateAiEntryInPlace(e,state.entries.indexOf(e));}
  const key=uncached.map(e=>keys.get(e.sourceKey)).sort().join('|');let promise=workflow.aiInflight.get(key);
  if(!promise){promise=localRequest('/ai/match',{method:'POST',body:{provider:s.aiProvider,apiKey:s.aiApiKey,excludeTerms:s.aiExcludeTerms||'',entries:uncached.map(e=>({key:e.sourceKey,summary:e.summary})),projects:state.projects,examples:getMappings().slice(0,30)},settings:s});workflow.aiInflight.set(key,promise);}
  try{
    const result=await promise;if(gen!==workflow.generation||state.syncing)return;
    if(!Array.isArray(result.matches))throw new Error('Keine gültige Antwort von der KI.');
    for(const old of uncached){const e=state.entries.find(e=>e.sourceKey===old.sourceKey);if(!e||e.projectId||e.isHidden||!e.isSelected||e.isSynced)continue;
      const match=result.matches.find(m=>m.key===e.sourceKey),m=match&&resolveProject(match.projectId,match.taskId);
      cache[keys.get(e.sourceKey)]={at:Date.now(),match:m?{projectId:m.projectId,taskId:m.taskId}:null};
      if(m)Object.assign(e,m,{aiSuggested:true});
    }
    persistAiCache(cache);
  }catch(e){if(gen===workflow.generation){state.aiWarning='KI-Zuordnung fehlgeschlagen: '+e.message;updateAlertsInPlace();}}
  finally{
    if(workflow.aiInflight.get(key)===promise)workflow.aiInflight.delete(key);
    if(gen===workflow.generation){for(const old of uncached){const e=state.entries.find(e=>e.sourceKey===old.sourceKey);if(!e)continue;e.aiPending=false;updateAiEntryInPlace(e,state.entries.indexOf(e));}saveDraft();reconcileLocal();updateWorkflowUI();}
  }
};
function renderStable(){const y=window.scrollY;render();document.querySelectorAll('.anim-fade-up,.anim-fade-in').forEach(e=>e.style.animation='none');window.scrollTo(0,y);}
window.workflowChanged=function(){if(state.syncing)return;saveDraft();reconcileLocal();updateWorkflowUI();};
for(const name of ['toggleEntry','hideEntry','showEntry','showAllHidden','deselectAll','pickProject','updateDescription']){const original=window[name];window[name]=function(...args){if(state.syncing)return;original(...args);workflowChanged();};}
for(const name of ['navDate','goToToday','openSettings','closeSettings','doDisconnect','editDescription','toggleProjectDropdown']){const original=window[name];window[name]=function(...args){if(state.syncing)return;saveDraft();return original(...args);};}
window.resolveConflict=function(index,decision){if(state.syncing)return;const e=state.entries[index];if(!e)return;if(decision==='additional'&&e.conflict!=='Möglicherweise bereits enthalten'){const l=ledgerV2();l.entries=l.entries.filter(r=>!(WF.recordContext(r,workflowCtx())&&r.sourceKey===e.sourceKey));l.allocations=l.allocations.filter(r=>!(WF.recordContext(r,workflowCtx())&&r.sourceKey===e.sourceKey));writeStore('goco-sync-ledger',l);}e.decision=decision;workflowChanged();renderStable();};
window.handleSync=async function(){if(state.syncing||!workflow.mocoFresh||!workflow.calendarFresh)return;saveDraft();reconcileLocal();const ctx=workflowCtx(),inputs=JSON.parse(JSON.stringify(planningInputs())),plan=workflow.plan,s={...state.settings};if(!plan?.items.length&&!workflow.reconciled?.allocations.length)return;const storageKey='goco-operation-'+WF.ctxKey(ctx);let operation=readStore(storageKey,null);if(!operation){operation={ctx,operationId:crypto.randomUUID(),items:plan.items,previewFingerprint:plan.fingerprint,planningInputs:inputs};writeStore(storageKey,operation);}state.syncing=true;workflow.notice='Buchung wird geprüft …';updateWorkflowUI();try{const result=await localRequest('/moco/commit',{method:'POST',body:operation,settings:s});if(result.activities)state.mocoActivities=result.activities;const l=ledgerV2();if(result.status==='confirmed'){const candidates=[...(result.activities||[])];for(const item of operation.items){const activity=candidates.find(a=>WF.signature(a)===WF.signature(item)&&result.confirmed.some(c=>String(c.activityId)===String(a.id))&&!l.entries.some(r=>WF.recordContext(r,ctx)&&String(r.activityId)===String(a.id)));if(!activity)continue;const source=operation.planningInputs.calendarEntries.find(e=>e.sourceKey===item.sourceKey),draft=operation.planningInputs.drafts[item.sourceKey]||{};l.entries.push({...item,account:ctx.account,userId:ctx.userId,activityId:activity.id,sourceFingerprint:source?WF.sourceSignature({...source,...draft}):undefined});candidates.splice(candidates.indexOf(activity),1);}const reconciled=WF.reconcileDay({...operation.planningInputs,ctx,activities:result.activities||[]});for(const a of result.allocations||workflow.reconciled.allocations){if(!l.allocations.some(x=>WF.recordContext(x,ctx)&&x.sourceKey===a.sourceKey&&String(x.activityId)===String(a.activityId)))l.allocations.push(a);}writeStore('goco-sync-ledger',l);localStorage.removeItem(storageKey);workflow.notice=result.readError?'Buchung bestätigt; MOCO-Nachprüfung fehlgeschlagen. Bitte aktualisieren.':'In MOCO eingetragen';workflow.mocoFresh=!result.readError;}else if(result.status==='changed'){localStorage.removeItem(storageKey);workflow.notice='MOCO hat sich geändert. Bitte die neue Vorschau prüfen und erneut bestätigen.';workflow.mocoFresh=true;}else{workflow.notice='Buchungsstatus unklar – in MOCO prüfen. Erneutes Prüfen sendet keine Buchung erneut.';workflow.mocoFresh=true;}}catch(e){workflow.notice='Buchung nicht abschließend bestätigt: '+e.message+' Erneutes Prüfen verwendet dieselbe Operation.';}finally{state.syncing=false;reconcileLocal();renderStable();}};
function fmtSeconds(n){return formatHours(n/60);}
const oldDashboard=renderDashboard;
renderDashboard=function(app){oldDashboard(app);app.querySelector('.sync-bar')?.parentElement.remove();const main=app.querySelector('main'),alerts=app.querySelector('#dashboard-alerts');const footer=document.createElement('div');footer.id='workflow-footer';footer.className='sync-bar';footer.style.cssText='position:sticky;bottom:1rem;margin-top:2rem;padding:1rem;display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap';main.append(footer);const moco=Array.from(main.children).find(x=>x.textContent.includes('In MOCO eingetragen ('));let mocoDetails=null;if(moco){mocoDetails=document.createElement('details');mocoDetails.open=workflow.mocoOpen;mocoDetails.innerHTML='<summary>Bereits in MOCO · '+state.mocoActivities.length+' Buchung'+(state.mocoActivities.length===1?'':'en')+'</summary>';moco.before(mocoDetails);mocoDetails.append(moco);mocoDetails.addEventListener('toggle',()=>workflow.mocoOpen=mocoDetails.open);}updateWorkflowUI();};
const oldSettings=renderSettings;renderSettings=function(app){oldSettings(app);const section=document.createElement('section');section.style.cssText='padding-top:1.5rem';section.innerHTML='<h2>Projekte</h2><button class="btn-secondary" onclick="refreshProjects()">Projekte aktualisieren</button>';app.querySelector('.settings-card').append(section);};
function updateWorkflowUI(){if(state.page!=='dashboard')return;const plan=workflow.plan;
const stats=document.getElementById('stats-cards');if(stats){const values=[['Im Kalender',state.entries.filter(e=>!e.isHidden).reduce((s,e)=>s+e.totalSeconds,0)],['In MOCO',state.mocoActivities.reduce((s,a)=>s+WF.secondsOf(a),0)],['Zur Buchung',plan?.totalSeconds||0]];stats.innerHTML=values.map(([title,seconds])=>'<div class="stat-card"><div class="font-display" style="font-size:2rem">'+fmtSeconds(seconds)+'</div><div style="font-size:.75rem;color:var(--ink-muted)">'+title+'</div></div>').join('');}
for(const [i,e] of state.entries.entries()){const card=document.getElementById('entry-card-'+i);if(!card)continue;let detail=card.querySelector('.coverage');if(!detail){detail=document.createElement('div');detail.className='coverage';detail.style.cssText='font-size:.8125rem;margin-top:.5rem';card.append(detail);}detail.innerHTML=e.conflict?'<div style="color:var(--warn-text)">'+esc(e.conflict)+' · '+fmtSeconds(e.totalSeconds)+' geplant · '+fmtSeconds(state.mocoActivities.filter(a=>WF.pair(a)===WF.pair(e)).reduce((s,a)=>s+WF.secondsOf(a),0))+' in MOCO</div><button class="btn-ghost" onclick="resolveConflict('+i+',\'additional\')">Zusätzlich buchen</button>'+(e.conflict==='Möglicherweise bereits enthalten'?'<button class="btn-ghost" onclick="resolveConflict('+i+',\'credit\')">Vorhandene Zeit anrechnen</button>':''):e.coveredSeconds?fmtSeconds(e.totalSeconds)+' · davon '+fmtSeconds(e.coveredSeconds)+' bereits abgedeckt':'';}
const footer=document.getElementById('workflow-footer');if(footer){const pending=readStore('goco-operation-'+dayKey(),null),can=(plan?.items.length||workflow.reconciled?.allocations.length||pending)&&workflow.mocoFresh&&workflow.calendarFresh&&!state.syncing;footer.innerHTML='<div style="color:#f5f2ec"><strong>'+fmtSeconds(plan?.totalSeconds||0)+' neu geplant</strong><div style="font-size:.8rem;color:#c1cbd5">'+esc(workflow.notice||(!workflow.mocoFresh?'MOCO-Stand wird geprüft.':''))+'</div>'+(plan?.conflicts.length?'<div>'+plan.conflicts.length+' Position(en) zur Prüfung zurückgestellt</div>':'')+'</div><button id="sync-bar-btn" class="btn-primary" onclick="handleSync()" '+(can?'':'disabled')+'>'+(state.syncing?'Prüfe und buche …':pending?'Buchungsstatus prüfen':'In MOCO eintragen')+'</button>';}
if(state.syncing)document.querySelectorAll('button,input,select,[role="checkbox"],[role="button"]').forEach(e=>{if('disabled'in e)e.disabled=true;});}
updateSyncBarInPlace=()=>updateWorkflowUI();updateStatsInPlace=()=>updateWorkflowUI();
const style=document.createElement('style');style.textContent='[id^="entry-card-"]{padding:1rem!important;max-height:none}.card-body .font-display{font-size:1.1rem!important}#workflow-footer button:disabled{opacity:.5;cursor:default}details summary{cursor:pointer;padding:.75rem;color:var(--ink-sec)}@media(max-width:600px){#workflow-footer{bottom:0!important}}';document.head.append(style);
