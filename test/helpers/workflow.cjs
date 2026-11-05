'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const publicScripts=path.join(__dirname, '../../src');
const scripts=process.env.GOCO_TEST_SCRIPTS || (fs.existsSync(publicScripts)?publicScripts:path.join(__dirname,'../../bundles/GOCO+.app/Contents/Resources/Scripts'));
const core = require(path.join(scripts, 'goco-sync-core.js'));
const source = fs.readFileSync(path.join(scripts, 'goco-workflow.js'), 'utf8');
const oldProject = {id:1,name:'Bestandsprojekt',active:true,customer:{name:'Beispiel'},tasks:[{id:11,name:'Design',active:true}]};
const newProject = {id:2,name:'Neues Projekt',active:true,customer:{name:'Beispiel'},tasks:[{id:21,name:'Konzept',active:true}]};
const event = {uid:'one',summary:'Termin',start:'2026-11-05T09:00:00',end:'2026-11-05T10:00:00',durationMinutes:60,isAllDay:false};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function app({projectsError,wait}={}) {
  const storage=new Map(), requests=[];
  const state={settings:{mocoSubdomain:'example',mocoApiKey:'test',mocoUserId:7,mocoAuthenticatedUserId:7,icalUrl:'https://example.invalid/calendar'},currentDate:new Date('2026-11-05T12:00:00'),projects:[oldProject],entries:[],mocoActivities:[],page:'dashboard',error:'',calendarRefreshing:false};
  const noop=()=>{};
  const context={console,URL,Date,Map,Set,JSON,Promise,TextEncoder,crypto:require('node:crypto').webcrypto,GOCO_SYNC_CORE:core,state,location:{origin:'http://localhost'},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    document:{createElement:()=>({style:{}}),head:{append:noop},querySelectorAll:()=>[],getElementById:()=>null},
    setTimeout:()=>1,clearTimeout:noop,scrollTo:noop,scrollY:0,
    formatDate:d=>d.toISOString().slice(0,10),formatTime:()=>'',formatHours:String,
    getMappings:()=>[],updateAlertsInPlace:noop,updateAiEntryInPlace:noop,resolveProject:()=>null,findMapping:()=>null,autoMatchProject:()=>null,render:noop,updateRefreshButtonInPlace:noop,
    fetchDashboardData:noop,runAiMatching:noop,apiGet:noop,apiPost:noop,
    renderDashboard:noop,renderSettings:noop,updateSyncBarInPlace:noop,updateStatsInPlace:noop,
    fetch:async (url,options)=>{requests.push({url,options});if(wait&&url.includes('/calendar'))await wait.promise;if(url.includes('/moco/projects')&&projectsError)throw new Error('MOCO offline');return {ok:true,json:async()=>url.includes('/moco/projects')?[oldProject,newProject]:url.includes('/calendar')?{events:[event]}:{}};}
  };
  context.window=context;vm.createContext(context);vm.runInContext(source,context);
  vm.runInContext("workflow.loadedKey=dayKey();workflow.projectsKey=accountKey();workflow.projectsAt=Date.now();workflow.calendarFresh=true;workflow.mocoFresh=true;workflow.raw=groupsFromEvents(["+JSON.stringify(event)+"],workflowCtx(),state.projects);reconcileLocal();",context);
  // Every test begins with a manual assignment and a locally edited description.
  Object.assign(state.entries[0],{projectId:1,taskId:11,projectName:'Bestandsprojekt',taskName:'Design',customerName:'Beispiel',description:'Manuell bearbeitet',isSelected:false});
  return {state,context,requests,storage,run:code=>vm.runInContext(code,context),workflow:()=>vm.runInContext('workflow',context)};
}

module.exports={app,deferred};
