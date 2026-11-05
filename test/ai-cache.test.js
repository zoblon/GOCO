'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {app,deferred}=require('./helpers/workflow.cjs');

test('AI matching migrates oversized legacy keys even when no entries need matching',async()=>{
  const a=app();Object.assign(a.state.settings,{aiProvider:'openai',aiApiKey:'synthetic-key'});
  a.storage.set('goco-ai-cache',JSON.stringify({['project-list'.repeat(10000)]:{at:Date.now(),match:{projectId:1,taskId:11}}}));
  await a.context.runAiMatching();
  const stored=a.storage.get('goco-ai-cache'),cache=JSON.parse(stored);
  assert.ok(stored.length<512);
  assert.equal(Object.keys(cache).length,1);
  assert.match(Object.keys(cache)[0],/^v2:[a-f0-9]{64}$/);
  assert.equal(Object.values(cache)[0].match.projectId,1);
});

test('quota recovery discards only the expendable AI cache',()=>{
  const a=app();
  a.storage.set('goco-mappings','manual mappings');a.storage.set('goco-sync-ledger','booking evidence');a.storage.set('goco-ai-cache','x'.repeat(900));
  const set=a.context.localStorage.setItem;
  a.context.localStorage.setItem=(key,value)=>{
    const used=[...a.storage].filter(([k])=>k!==key).reduce((s,[,v])=>s+v.length,0)+value.length;
    if(used>1000){const e=new Error('Full');e.name='QuotaExceededError';throw e;}
    set(key,value);
  };
  a.context.writeStore('goco-drafts',{description:'edited description'.repeat(10)});
  assert.equal(JSON.parse(a.storage.get('goco-drafts')).description,'edited description'.repeat(10));
  assert.equal(a.storage.get('goco-mappings'),'manual mappings');
  assert.equal(a.storage.get('goco-sync-ledger'),'booking evidence');
  assert.equal(a.storage.has('goco-ai-cache'),false);
});

test('saving a large AI suggestion cache bounds its size and evicts expired misses',()=>{
  const a=app(),now=Date.now(),cache={};
  for(let i=0;i<600;i++)cache['v2:'+String(i).padStart(64,'0')]={at:now-i,match:{projectId:1,taskId:11,unused:'x'.repeat(1500)}};
  cache.expired={at:now-2*3600000,match:null};
  a.context.persistAiCache(cache);
  const stored=a.storage.get('goco-ai-cache');
  assert.ok(stored.length<=262144);assert.ok(Object.keys(JSON.parse(stored)).length>0);
  assert.equal(JSON.parse(stored).expired,undefined);
});

test('cache writes survive a quota limit without deleting mappings or bookings',()=>{
  const a=app(),set=a.context.localStorage.setItem;
  a.storage.set('goco-mappings','manual mappings');a.storage.set('goco-sync-ledger','booking evidence');
  a.context.localStorage.setItem=(key,value)=>{if(key==='goco-ai-cache'&&value.length>500){const e=new Error('Full');e.name='QuotaExceededError';throw e;}set(key,value);};
  const cache={};for(let i=0;i<20;i++)cache['v2:'+String(i).padStart(64,'0')]={at:Date.now(),match:{projectId:1,taskId:11}};
  a.context.persistAiCache(cache);
  assert.ok(a.storage.get('goco-ai-cache').length<=500);
  assert.equal(a.storage.get('goco-mappings'),'manual mappings');assert.equal(a.storage.get('goco-sync-ledger'),'booking evidence');
});

test('manual choices made during asynchronous AI cache hashing are not sent for reassignment',async()=>{
  const a=app(),wait=deferred(),digest=a.context.crypto.subtle.digest.bind(a.context.crypto.subtle);
  Object.assign(a.state.settings,{aiProvider:'openai',aiApiKey:'synthetic-key'});
  Object.assign(a.state.entries[0],{projectId:null,taskId:null,isSelected:true});
  a.context.crypto={subtle:{digest:async(...args)=>{await wait.promise;return digest(...args);}}};
  const matching=a.context.runAiMatching();await new Promise(resolve=>setImmediate(resolve));
  a.state.entries=[{...a.state.entries[0],projectId:1,taskId:11,description:'Manual choice'}];
  wait.resolve();await matching;
  assert.equal(a.requests.filter(r=>r.url==='/api/ai/match').length,0);
  assert.equal(a.state.entries[0].projectId,1);
  assert.equal(a.state.entries[0].description,'Manual choice');
});
