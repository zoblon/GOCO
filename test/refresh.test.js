'use strict';
// Exercise the shipped workflow with browser storage and upstream requests isolated.
const test = require('node:test');
const assert = require('node:assert/strict');
const {app,deferred}=require('./helpers/workflow.cjs');

test('one click exposes a newly created MOCO project despite a warm client cache',async()=>{
  const a=app();await a.context.hardReload();
  assert.equal(a.state.projects.some(p=>p.id===2),true);
  assert.ok(a.requests.some(r=>r.url==='/api/moco/projects?refresh=1'),'bypass the server cache as well');
  assert.equal(a.state.calendarRefreshResult,'Aktualisiert');
  assert.equal(a.state.entries[0].description,'Manuell bearbeitet');
  assert.equal(a.state.entries[0].projectId,1);
  assert.equal(a.state.entries[0].isSelected,false);
});

test('manual edits made while refresh is pending survive the response',async()=>{
  const wait=deferred(),a=app({wait});const refresh=a.context.hardReload();
  await new Promise(resolve=>setImmediate(resolve));
  a.state.entries[0].description='Während des Ladens bearbeitet';
  wait.resolve();await refresh;
  assert.equal(a.state.entries[0].description,'Während des Ladens bearbeitet');
});

test('failed project refresh keeps the previous list and does not report success',async()=>{
  const a=app({projectsError:true});await a.context.hardReload();
  assert.equal(a.state.projects.length,1);
  assert.equal(a.state.calendarRefreshResult,'');
  assert.match(a.state.error,/MOCO offline/);
  assert.equal(a.state.calendarRefreshing,false);
});

test('a late failure from the previous day does not overwrite the current day',async()=>{
  const wait=deferred(),a=app({wait});const refresh=a.context.hardReload();
  await new Promise(resolve=>setImmediate(resolve));
  a.state.currentDate=new Date('2026-11-06T12:00:00');
  a.state.error='Aktueller Hinweis';a.workflow().calendarFresh=true;
  wait.reject(new Error('Alter Kalenderfehler'));await refresh;
  assert.equal(a.state.error,'Aktueller Hinweis');
  assert.equal(a.workflow().calendarFresh,true);
});

test('a second click while loading does not issue a second refresh',async()=>{
  const wait=deferred(),a=app({wait});const refresh=a.context.hardReload();
  await new Promise(resolve=>setImmediate(resolve));await a.context.hardReload();
  wait.resolve();await refresh;
  assert.equal(a.requests.filter(r=>r.url==='/api/cache/clear').length,1);
});
