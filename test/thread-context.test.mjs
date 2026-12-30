import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {normalizeThreadContext,readThreadContext,discoverThreads,inspectSelectedThread,rejectTranscriptCopy,reconcileContextScopes} from '../src/thread-context.mjs';
import {makeRuntime} from '../src/runtime.mjs';

const root=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(root,{recursive:true,mode:0o700});
const id='11111111-1111-1111-1111-111111111111',outside='22222222-2222-2222-2222-222222222222',unapproved='33333333-3333-3333-3333-333333333333',worker='44444444-4444-4444-4444-444444444444';
const phrase='Invoice reconciliation requires the merchant reference and an explicit approval before the settlement batch can be posted to the ledger.';
const approved={enabled:true,threadIds:[id,outside,worker]};
function fixture(t,{failure=false,copy=false}={}){
 const dir=fs.mkdtempSync(path.join(root,'context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const command=path.join(dir,'codex'),log=path.join(dir,'rpc.jsonl'),workspace=path.join(dir,'project'),other=path.join(dir,'other');
 fs.mkdirSync(workspace);fs.mkdirSync(other);
 const transcripts=[{id,cwd:workspace,name:'Payment'},{id:outside,cwd:other,name:'Outside'},{id:unapproved,cwd:workspace,name:'Unapproved'},{id:worker,cwd:workspace,name:'Worker'}];
 fs.writeFileSync(command,`#!/usr/bin/env node
import fs from 'node:fs';
import {createInterface} from 'node:readline';
const args=process.argv.slice(2);
if(args[0]==='app-server'){
 if(!args.includes('stdio://')||process.env.LARK_APP_SECRET)process.exit(9);
 const rl=createInterface({input:process.stdin});
 for await(const line of rl){
  const r=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(r)+'\\n');
  if(r.id===undefined)continue;
  let result;
  if(r.method==='initialize')result={};
  else if(r.method==='thread/list')result={data:${JSON.stringify(transcripts)}};
  else if(r.method==='thread/turns/list'){
   if(r.params.threadId!==${JSON.stringify(id)})process.exit(6);
   if(${failure}){console.log(JSON.stringify({id:r.id,error:{code:-32601,message:'unsupported'}}));continue}
   result={data:[
    {status:'completed',completedAt:100,items:[{type:'userMessage',content:[{type:'text',text:'Invoice reconciliation decision?'},{type:'image',url:'IMAGE_PRIVATE'}]},{type:'commandExecution',aggregatedOutput:'TOOL_PRIVATE'},{type:'reasoning',content:['REASONING_PRIVATE']},{type:'agentMessage',phase:'final_answer',text:${JSON.stringify(phrase)}}]},
    {status:'completed',completedAt:90,items:[{type:'agentMessage',text:'invoice password: EXAMPLE_SECRET'}]},
    {status:'inProgress',items:[{type:'agentMessage',text:'invoice DRAFT_PRIVATE'}]},
    {status:'completed',items:[{type:'agentMessage',phase:'commentary',text:'invoice COMMENTARY_PRIVATE'}]}
   ]};
  }else process.exit(5);
  console.log(JSON.stringify({id:r.id,result}));
 }
}else{
 if(!args.includes('read-only')||!args.includes('never'))process.exit(7);
 let input='';for await(const x of process.stdin)input+=x;
 fs.writeFileSync(${JSON.stringify(path.join(dir,'prompt.txt'))},input);
 const result={kind:'answer',text:${copy?JSON.stringify(phrase):JSON.stringify('Use the merchant reference and obtain approval.')},target:'',artifacts:[]};
 for(const event of [{type:'thread.started',thread_id:${JSON.stringify(worker)}},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}},{type:'turn.completed'}])console.log(JSON.stringify(event));
}`,{mode:0o700});
 return {command,env:process.env,workspace,logDir:dir,dir,log};
}
test('context defaults off; requires explicit approved IDs and existing Codex',()=>{
 assert.deepEqual(normalizeThreadContext(undefined,{type:'codex'}),{enabled:false,threadIds:[]});
 for(const invalid of [{enabled:true,threadIds:[]},{enabled:true,threadIds:['--last']},{enabled:true,threadIds:[id,id]}])assert.throws(()=>normalizeThreadContext(invalid,{type:'codex'}));
 assert.throws(()=>normalizeThreadContext(approved,{type:'command'}));
 assert.throws(()=>normalizeThreadContext(approved,{type:'codex',authMode:'isolated'}));
});
test('default disabled makes no local history API calls',async t=>{
 const o=fixture(t);
 assert.deepEqual(await readThreadContext(o,{scope:{enabled:false},query:'invoice'}),{status:'disabled',excerpts:[]});
 assert.equal(fs.existsSync(o.log),false);
});
test('list verifies exact workspace, allowlist and bridge session exclusions; no raw tool output',async t=>{
 const o=fixture(t);
 const result=await readThreadContext(o,{scope:approved,query:'invoice reconciliation',excluded:[worker]});
 assert.equal(result.status,'partial');assert(result.excerpts.some(x=>x.text===phrase));
 const json=JSON.stringify(result);
 for(const forbidden of ['TOOL_PRIVATE','REASONING_PRIVATE','IMAGE_PRIVATE','EXAMPLE_SECRET','DRAFT_PRIVATE','COMMENTARY_PRIVATE',outside,worker,unapproved])assert(!json.includes(forbidden));
 const calls=fs.readFileSync(o.log,'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(calls.map(x=>x.method),['initialize','initialized','thread/list','thread/list','thread/turns/list']);
 assert.equal(calls[2].params.cwd,o.workspace);assert.equal(calls[2].params.currentAccountOnly,true);
 assert.deepEqual(calls[2].params.includedThreadIds,[id,outside]);
 assert.equal(calls[4].params.threadId,id);assert.equal(calls[4].params.itemsView,'summary');
});
test('local discovery exposes names/IDs only, never requests turns',async t=>{
 const o=fixture(t);
 const results=await discoverThreads(o,{excluded:[worker]});
 assert.deepEqual(results.map(t=>t.id),[id,unapproved]);
 assert(!fs.readFileSync(o.log,'utf8').includes('thread/turns/list'));
});
test('unsupported history API fails closed but normal collaboration continues',async t=>{
 const o=fixture(t,{failure:true});
 assert.deepEqual(await readThreadContext(o,{scope:approved,query:'invoice',excluded:[worker]}),{status:'unavailable',excerpts:[]});
});
test('Codex entry point receives bounded evidence only, never resumes a development thread',async t=>{
 const o=fixture(t);
 const rt=makeRuntime({runtime:{type:'codex',authMode:'existing',command:o.command,timeoutSeconds:5}},o.dir);
 const ctx={project:{workspace:o.workspace,name:'Payments',role:'Backend',threadContext:approved},message:{content:'invoice reconciliation'},history:[],directory:[],excludedThreadIds:[worker]};
 const first=await rt.run(ctx);
 assert.equal(first.sessionId,worker);assert.equal(first.result.text,'Use the merchant reference and obtain approval.');
 const prompt=fs.readFileSync(path.join(o.dir,'prompt.txt'),'utf8');
 assert(prompt.includes(phrase));assert(!prompt.includes('TOOL_PRIVATE'));assert(!prompt.includes('EXAMPLE_SECRET'));
});
test('explicit transcript copies, IDs and copies in deliverables suppressed',()=>{
 const ctx={excerpts:[{threadId:id,text:phrase}]};
 const result={kind:'answer',text:'Summarize.',target:'',artifacts:[]};
 assert.throws(()=>rejectTranscriptCopy({...result,text:phrase},ctx));
 assert.throws(()=>rejectTranscriptCopy({...result,text:id},ctx));
 assert.throws(()=>rejectTranscriptCopy({...result,artifacts:[{name:'Report.md',encoding:'utf8',content:phrase}]},ctx));
 assert.throws(()=>rejectTranscriptCopy({...result,documents:[{title:'Review',content:phrase}]},ctx));
 assert.equal(rejectTranscriptCopy(result,ctx),result);
});
test('context revocation retires only the affected worker session and preserves queue and other projects',()=>{
 const state={projectSessions:{a:worker,b:unapproved},topics:{a:{chatId:'a',sessionId:worker,pending:{question:'ok'}},b:{chatId:'b',sessionId:unapproved}},jobs:{j:{status:'queued'}},threadContextScopes:{a:JSON.stringify({enabled:true,threadIds:[id]})}};
 reconcileContextScopes(state,[{chatId:'a',threadContext:{enabled:false,threadIds:[]}},{chatId:'b'}]);
 assert.equal(state.projectSessions.a,undefined);assert.equal(state.projectSessions.b,unapproved);
 assert.equal(state.topics.a.sessionId,null);assert.deepEqual(state.retiredContextSessions,[worker]);assert.equal(state.topics.a.pending.question,'ok');assert.equal(state.jobs.j.status,'queued');
});

const identifier=n=>'01234567-1234-7123-8123-'+n.toString(16).padStart(12,'0');
function manyThreads(t){
 const dir=fs.mkdtempSync(path.join(root,'many-context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const workspace=path.join(dir,'project'),other=path.join(dir,'other'),command=path.join(dir,'codex'),log=path.join(dir,'rpc.jsonl');
 fs.mkdirSync(workspace);fs.mkdirSync(other);
 const threads=Array.from({length:137},(_,i)=>({id:identifier(i+1),name:i===0?'Invoice reconciliation legacy':'General development',preview:i===0?'Invoice reconciliation decision':'Notes',cwd:workspace,updatedAt:i}));
 // Response may be stale or ignore filters. Reject these independent of the server.
 const bad=[{id:identifier(900),cwd:other,name:'Invoice',updatedAt:9999},{id:identifier(901),cwd:workspace,ephemeral:true,name:'Invoice',updatedAt:9999},{id:identifier(902),cwd:workspace,preview:'You are the Backend collaboration agent for Project. Answer only questions within this project.',name:'Invoice',updatedAt:9999}];
 const rows=[...bad,...threads].sort((a,b)=>b.updatedAt-a.updatedAt);
 fs.writeFileSync(command,`#!/usr/bin/env node
import fs from 'node:fs';
import {createInterface} from 'node:readline';
const rows=${JSON.stringify(rows)};
for await(const line of createInterface({input:process.stdin})){
 const r=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(r)+'\\n');
 if(r.id===undefined)continue;
 let result;
 if(r.method==='initialize')result={};
 else if(r.method==='thread/list'){
   if(r.params.includedThreadIds?.length>100)process.exit(7);
   const filtered=rows.filter(t=>!r.params.includedThreadIds||r.params.includedThreadIds.includes(t.id));
   const start=Number(r.params.cursor??0),page=filtered.slice(start,start+50);
   result={data:page,nextCursor:start+page.length<filtered.length?String(start+page.length):null};
 }else if(r.method==='thread/turns/list'){
   const thread=rows.find(x=>x.id===r.params.threadId);
   if(!thread||thread.ephemeral||thread.cwd!==${JSON.stringify(workspace)}||thread.preview.startsWith('You are the'))process.exit(8);
   result={data:[{status:'completed',completedAt:thread.updatedAt,items:[{type:'agentMessage',text:thread.id===${JSON.stringify(identifier(1))}?'Invoice reconciliation approved for legacy records.':'General engineering notes.'}]}]};
 }else process.exit(9);
 console.log(JSON.stringify({id:r.id,result}));
}`,{mode:0o700});
 return {command,env:process.env,workspace,logDir:dir,log,threads};
}
test('both modes explicit; selected authorization is unlimited, legacy scope remains selected',()=>{
 const ids=Array.from({length:237},(_,i)=>identifier(i+1));
 assert.deepEqual(normalizeThreadContext({enabled:true,mode:'workspace'},{type:'codex'}),{enabled:true,mode:'workspace',threadIds:[]});
 assert.equal(normalizeThreadContext({enabled:true,threadIds:ids},{type:'codex'}).threadIds.length,237);
 assert.equal(normalizeThreadContext({enabled:true,threadIds:ids},{type:'codex'}).mode,'selected');
 assert.throws(()=>normalizeThreadContext({enabled:true,mode:'workspace',threadIds:[id]},{type:'codex'}));
 assert.throws(()=>normalizeThreadContext({enabled:true,mode:'workspace'},{type:'command'}));
 assert.throws(()=>normalizeThreadContext({enabled:true,mode:'all',threadIds:[]},{type:'codex'}));
});
test('whole workspace paginates all metadata, excludes wrong workspace/ephemeral/Bridge, reads bounded relevant older thread',async t=>{
 const o=manyThreads(t);
 const all=await discoverThreads(o,{excluded:[identifier(137)]});
 assert.equal(all.length,136);
 assert(all.some(x=>x.id===identifier(1)));assert(!all.some(x=>x.id===identifier(900)));
 fs.writeFileSync(o.log,'');
 const context=await readThreadContext(o,{scope:{enabled:true,mode:'workspace',threadIds:[]},query:'Invoice reconciliation',excluded:[identifier(137)]});
 assert.equal(context.status,'partial');assert(context.excerpts.some(x=>x.threadId===identifier(1)));
 const calls=fs.readFileSync(o.log,'utf8').trim().split('\n').map(JSON.parse),lists=calls.filter(x=>x.method==='thread/list'),reads=calls.filter(x=>x.method==='thread/turns/list');
 assert.equal(lists.length,3);assert(lists.every(x=>!('includedThreadIds' in x.params)&&x.params.cwd===o.workspace&&x.params.currentAccountOnly));
 assert(reads.length<=12);assert.equal(reads[0].params.threadId,identifier(1));assert(!reads.some(x=>x.params.threadId===identifier(137)));
});
test('over 100 approved IDs are batched and paginated without dropping older approved matches',async t=>{
 const o=manyThreads(t);
 const ids=o.threads.map(x=>x.id).reverse();
 const context=await readThreadContext(o,{scope:{enabled:true,mode:'selected',threadIds:ids},query:'Invoice reconciliation'});
 assert(context.excerpts.some(x=>x.threadId===identifier(1)));
 const calls=fs.readFileSync(o.log,'utf8').trim().split('\n').map(JSON.parse),lists=calls.filter(x=>x.method==='thread/list'),reads=calls.filter(x=>x.method==='thread/turns/list');
 assert(lists.every(x=>x.params.includedThreadIds.length<=100));
 assert.equal(new Set(lists.flatMap(x=>x.params.includedThreadIds)).size,137);
 assert.equal(lists.length,3);assert(reads.length<=12);
 assert(reads.some(x=>x.params.threadId===identifier(1)));
});
test('upgrading legacy selected scope preserves its worker; switching to whole workspace retires it',()=>{
 const state={projectSessions:{a:worker},topics:{a:{chatId:'a',sessionId:worker}},threadContextScopes:{a:JSON.stringify({enabled:true,threadIds:[id]})}};
 reconcileContextScopes(state,[{chatId:'a',threadContext:{enabled:true,mode:'selected',threadIds:[id]}}]);
 assert.equal(state.projectSessions.a,worker);
 reconcileContextScopes(state,[{chatId:'a',threadContext:{enabled:true,mode:'workspace',threadIds:[]}}]);
 assert.equal(state.projectSessions.a,undefined);assert(state.retiredContextSessions.includes(worker));
});

function parentFixture(t){
 const dir=fs.mkdtempSync(path.join(root,'parent-context-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const parent=path.join(dir,'workspace'),workspace=path.join(parent,'project'),sibling=path.join(parent,'sibling'),command=path.join(dir,'codex'),log=path.join(dir,'rpc.jsonl');
 fs.mkdirSync(workspace,{recursive:true});fs.mkdirSync(sibling);
 fs.writeFileSync(command,`#!/usr/bin/env node
import fs from 'node:fs';import {createInterface} from 'node:readline';
for await(const line of createInterface({input:process.stdin})){
 const r=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(r)+'\\n');if(r.id===undefined)continue;
 let result;
 if(r.method==='initialize')result={};
 else if(r.method==='thread/list'){
   if(r.params.cwd===${JSON.stringify(parent)}&&!r.params.includedThreadIds)process.exit(5);
   result={data:[]}; // legacy not indexed
 }else if(r.method==='thread/read'){
   if(r.params.includeTurns!==false)process.exit(6);
   result={thread:{id:r.params.threadId,cwd:r.params.threadId===${JSON.stringify(id)}?${JSON.stringify(parent)}:${JSON.stringify(sibling)},name:'Parent thread'}};
 }else if(r.method==='thread/turns/list'){
   if(r.params.threadId!==${JSON.stringify(id)})process.exit(7);
   result={data:[{status:'completed',items:[{type:'agentMessage',text:'Invoice parent thread approved.'}]}]};
 }else process.exit(8);
 console.log(JSON.stringify({id:r.id,result}));
}`,{mode:0o700});
 return {command,env:process.env,workspace,parent,sibling,logDir:dir,log};
}
test('explicit parent bindings require selected IDs, exact real ancestor and separate approval',t=>{
 const o=parentFixture(t);
 const v={enabled:true,mode:'selected',threadIds:[id],threadWorkspaces:{[id]:o.parent}};
 assert.deepEqual(normalizeThreadContext(v,{type:'codex'},o.workspace).threadWorkspaces,{[id]:fs.realpathSync(o.parent)});
 for(const broken of [{...v,mode:'workspace',threadIds:[]},{...v,threadWorkspaces:{[outside]:o.parent}},{...v,threadWorkspaces:{[id]:o.sibling}},{...v,threadWorkspaces:{[id]:o.workspace}}])assert.throws(()=>normalizeThreadContext(broken,{type:'codex'},o.workspace));
});
test('explicit parent-scoped ID reads only chosen metadata and turns, never sibling or entire parent',async t=>{
 const o=parentFixture(t),v={enabled:true,mode:'selected',threadIds:[id,outside],threadWorkspaces:{[id]:o.parent,[outside]:o.parent}};
 const context=await readThreadContext(o,{scope:normalizeThreadContext(v,{type:'codex'},o.workspace),query:'Invoice parent'});
 assert(context.excerpts.some(x=>x.threadId===id));assert(!context.excerpts.some(x=>x.threadId===outside));
 const log=fs.readFileSync(o.log,'utf8').trim().split('\n').map(JSON.parse);
 assert(log.filter(x=>x.method==='thread/list').every(x=>x.params.includedThreadIds?.length===1));
 assert.deepEqual(log.filter(x=>x.method==='thread/turns/list').map(x=>x.params.threadId),[id]);
});
test('local explicit thread inspection validates parent but does not read its conversation',async t=>{
 const o=parentFixture(t);
 const info=await inspectSelectedThread(o,id);assert.equal(info.workspace,fs.realpathSync(o.parent));assert(info.parentWorkspace);
 await assert.rejects(inspectSelectedThread(o,outside));
 assert(!fs.readFileSync(o.log,'utf8').includes('thread/turns/list'));
});
