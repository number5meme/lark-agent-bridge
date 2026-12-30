import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {loadCapabilities,readManagement,managementPending,bindManagement,decideCapability,notifyCapabilities,managementThreadIds,reconcileManagementExclusions} from '../src/management.mjs';
import {inspectManagementThread,deliverManagementNotice} from '../src/management-codex.mjs';
const testRoot=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(testRoot,{recursive:true,mode:0o700});
const id='12345678-1234-7234-8234-123456789abc',other='12345678-1234-7234-8234-123456789abd';
function fixture(t,{enabled=false,runtime='codex'}={}){
 const dir=fs.mkdtempSync(path.join(testRoot,'management-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const stateDir=path.join(dir,'.state'),workspace=path.join(dir,'workspace');fs.mkdirSync(stateDir);fs.mkdirSync(workspace);
 const config={stateDir,runtime:{type:runtime,authMode:'existing',command:'codex'},projects:[{chatId:'oc_fixture',name:'Fixture',threadContext:{enabled,threadIds:[]}}]};
 const manifest=JSON.parse(fs.readFileSync(path.join(projectRoot,'capabilities.json'),'utf8'));manifest.capabilities=manifest.capabilities.filter(c=>c.id==='project-thread-context');fs.writeFileSync(path.join(dir,'capabilities.json'),JSON.stringify(manifest));
 return {dir,stateDir,workspace,config,root:dir};
}
test('new consent capability is pending, never enables it; existing explicit permission is recognized',t=>{
 const f=fixture(t),pending=managementPending(f.config,f.root);
 assert.equal(pending.pending.length,1);assert.equal(f.config.projects[0].threadContext.enabled,false);
 const current=fixture(t,{enabled:true});
 assert.equal(managementPending(current.config,current.root).pending.length,0);
 assert.equal(Object.values(readManagement(current.stateDir).decisions)[0].decision,'enabled');
 const generic=fixture(t,{runtime:'command'});assert.equal(managementPending(generic.config,generic.root).pending.length,0);
});
test('local binding records exact install thread and requires explicit rebind; never accepts selected dev thread',async t=>{
 const f=fixture(t);let seen;
 const inspect=async(opts,x,excluded)=>{seen={x,excluded};return {threadId:x,cwd:f.workspace,name:'Install'}};
 const first=await bindManagement(f.config,{threadId:id,root:f.root,inspect});
 assert.equal(first.binding.threadId,id);assert.match(first.message,/不要删除或归档/);
 assert.equal(seen.x,id);assert.deepEqual(managementThreadIds(f.stateDir),[id]);
 assert.equal((await bindManagement(f.config,{threadId:other,root:f.root,inspect})).binding.threadId,id);
 f.config.projects[0].threadContext.threadIds=[other];
 await assert.rejects(bindManagement(f.config,{threadId:other,root:f.root,replace:true,inspect:async(_,x,excluded)=>{assert(excluded.includes(x));throw Error('selected development thread')}}));
 f.config.projects[0].threadContext.threadIds=[];
 await bindManagement(f.config,{threadId:other,root:f.root,replace:true,inspect});
 assert.deepEqual(managementThreadIds(f.stateDir),[id,other]);
});
test('one proactive notice per capability revision; explicit decline does not prompt again on ordinary update',async t=>{
 const f=fixture(t);await bindManagement(f.config,{threadId:id,root:f.root,inspect:async()=>({threadId:id,cwd:f.workspace})});
 const messages=[];
 const deliver=async(b,logs,prompt)=>{messages.push(prompt);assert.equal(b.threadId,id);return {status:'sent',turnId:'fixture'}};
 assert.equal((await notifyCapabilities(f.config,{root:f.root,deliver})).status,'sent');
 assert.equal((await notifyCapabilities(f.config,{root:f.root,deliver})).status,'no_pending');
 assert.equal(messages.length,1);assert.match(messages[0],/不要执行工具、修改配置/);
 assert.equal(f.config.projects[0].threadContext.enabled,false);
 const prev=process.env.CODEX_THREAD_ID;delete process.env.CODEX_THREAD_ID;
 try{decideCapability(f.config,{chatId:'oc_fixture',capability:'project-thread-context',decision:'declined'},f.root)}
 finally{if(prev!==undefined)process.env.CODEX_THREAD_ID=prev}
 assert.equal(managementPending(f.config,f.root).pending.length,0);
 const m={schema:1,capabilities:loadCapabilities(f.root).map(x=>({...x,permissionRevision:2,recognizeExisting:false}))};
 fs.writeFileSync(path.join(f.root,'capabilities.json'),JSON.stringify(m));
 assert.equal(managementPending(f.config,f.root).pending.length,1);
 assert.equal((await notifyCapabilities(f.config,{root:f.root,deliver})).status,'sent');assert.equal(messages.length,2);
});
test('unbound or occupied thread keeps queue; local fallback once; uncertain delivery not retried',async t=>{
 const f=fixture(t);let fallback=0,deliver=0;
 assert.equal((await notifyCapabilities(f.config,{root:f.root,fallback:async()=>{fallback++;return true}})).status,'needs_binding');
 assert.equal((await notifyCapabilities(f.config,{root:f.root,fallback:async()=>{fallback++;return true}})).status,'no_pending');
 assert.equal(fallback,1);assert.equal(managementPending(f.config,f.root).pending.length,1);
 await bindManagement(f.config,{threadId:id,root:f.root,inspect:async()=>({threadId:id,cwd:f.workspace})});
 const options={root:f.root,now:1000,deliver:async()=>{deliver++;return {status:'retry'}},fallback:async()=>{fallback++;return true}};
 assert.equal((await notifyCapabilities(f.config,options)).status,'retry');
 assert.equal((await notifyCapabilities(f.config,{...options,now:2000})).status,'no_pending');
 assert.equal((await notifyCapabilities(f.config,{...options,now:400000,deliver:async()=>{deliver++;return {status:'uncertain'}}})).status,'uncertain');
 assert.equal((await notifyCapabilities(f.config,{...options,now:900000})).status,'no_pending');assert.equal(deliver,2);
 assert.equal(managementPending(f.config,f.root).pending.length,1);
});
test('enabled decision requires actual explicitly configured feature',t=>{
 const f=fixture(t);
 assert.throws(()=>decideCapability(f.config,{chatId:'oc_fixture',capability:'project-thread-context',decision:'enabled'},f.root));
 f.config.projects[0].threadContext.enabled=true;
 assert.equal(decideCapability(f.config,{chatId:'oc_fixture',capability:'project-thread-context',decision:'enabled'},f.root).decision,'enabled');
 assert.equal(managementPending(f.config,f.root).pending.length,0);
});
function serverFixture(t,{busy=false,failResume=false,turnError=false}={}){
 const f=fixture(t),command=path.join(f.dir,'fake-codex'),log=path.join(f.dir,'rpc.jsonl');
 fs.writeFileSync(command,`#!/usr/bin/env node
import fs from 'node:fs';import {createInterface} from 'node:readline';
const threadId=${JSON.stringify(id)},cwd=${JSON.stringify(f.workspace)};
for await(const line of createInterface({input:process.stdin})){
 const r=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(r)+'\\n');if(r.id===undefined)continue;
 let result;
 if(r.method==='initialize')result={};
 else if(r.method==='thread/read')result={thread:{id:threadId,cwd,status:{type:${JSON.stringify(busy?'active':'notLoaded')}}}};
 else if(r.method==='thread/resume'){
   if(${failResume}){console.log(JSON.stringify({id:r.id,error:{code:-1,message:'active writer'}}));continue}
   result={thread:{id:threadId,cwd,status:{type:'idle'}}};
 }else if(r.method==='turn/start'){
   if(${turnError}){console.log(JSON.stringify({id:r.id,error:{code:-1,message:'failed'}}));continue}
   result={turn:{id:'turn1',status:'inProgress'}};
   console.log(JSON.stringify({id:r.id,result}));
   console.log(JSON.stringify({method:'turn/completed',params:{threadId,turn:{id:'turn1',status:'completed'}}}));continue;
 }else process.exit(9);
 console.log(JSON.stringify({id:r.id,result}));
}`,{mode:0o700});
 const binding={kind:'codex',threadId:id,command,cwd:f.workspace};
 return {...f,binding,log};
}
test('native notification resumes verified exact management thread; no changes to policies or new thread',async t=>{
 const f=serverFixture(t),info=await inspectManagementThread({...f.binding,logDir:f.stateDir,env:process.env},id);
 assert.equal(info.threadId,id);fs.writeFileSync(f.log,'');
 const result=await deliverManagementNotice(f.binding,f.stateDir,'Ask owner to enable, no tools.',[],{env:process.env,timeoutMs:5000});
 assert.equal(result.status,'sent');
 const log=fs.readFileSync(f.log,'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(log.map(x=>x.method),['initialize','initialized','thread/read','thread/resume','turn/start']);
 const res=log[3].params,start=log[4].params;
 assert.equal(res.threadId,id);assert.equal(start.threadId,id);assert.equal(start.toolOutput.kind,'automation');
 for(const k of ['approvalPolicy','sandbox','sandboxPolicy','cwd','model','config'])assert(!(k in res)&&!(k in start));
});
test('active or writer-locked native thread does not start a turn; rejected turn is uncertain',async t=>{
 const busy=serverFixture(t,{busy:true}),locked=serverFixture(t,{failResume:true}),bad=serverFixture(t,{turnError:true});
 for(const f of [busy,locked]){
   assert.equal((await deliverManagementNotice(f.binding,f.stateDir,'notice',[],{env:process.env,timeoutMs:5000})).status,'retry');
   assert(!fs.readFileSync(f.log,'utf8').includes('turn/start'));
 }
 assert.equal((await deliverManagementNotice(bad.binding,bad.stateDir,'notice',[],{env:process.env,timeoutMs:5000})).status,'uncertain');
});

test('binding a management thread retires prior context-bearing worker, not ordinary worker or queued jobs',()=>{
 const state={projectSessions:{a:'worker-a',b:'worker-b'},topics:{a:{chatId:'a',sessionId:'worker-a'},b:{chatId:'b',sessionId:'worker-b'}},jobs:{j:{status:'queued'}}};
 const projects=[{chatId:'a',threadContext:{enabled:true}},{chatId:'b',threadContext:{enabled:false}}];
 assert(reconcileManagementExclusions(state,projects,[id]));
 assert.equal(state.projectSessions.a,undefined);assert.equal(state.projectSessions.b,'worker-b');assert.equal(state.topics.a.sessionId,null);
 assert.deepEqual(state.retiredContextSessions,['worker-a']);assert.equal(state.jobs.j.status,'queued');
 assert(!reconcileManagementExclusions(state,projects,[id]));
});
