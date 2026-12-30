import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {normalizeThreadContext,readThreadContext,discoverThreads,rejectTranscriptCopy,reconcileContextScopes} from '../src/thread-context.mjs';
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
 assert.deepEqual(calls.map(x=>x.method),['initialize','initialized','thread/list','thread/turns/list']);
 assert.equal(calls[2].params.cwd,o.workspace);assert.equal(calls[2].params.currentAccountOnly,true);
 assert.deepEqual(calls[2].params.includedThreadIds,[id,outside]);
 assert.equal(calls[3].params.threadId,id);assert.equal(calls[3].params.itemsView,'summary');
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
 assert.equal(rejectTranscriptCopy(result,ctx),result);
});
test('context revocation retires only the affected worker session and preserves queue and other projects',()=>{
 const state={projectSessions:{a:worker,b:unapproved},topics:{a:{chatId:'a',sessionId:worker,pending:{question:'ok'}},b:{chatId:'b',sessionId:unapproved}},jobs:{j:{status:'queued'}},threadContextScopes:{a:JSON.stringify({enabled:true,threadIds:[id]})}};
 reconcileContextScopes(state,[{chatId:'a',threadContext:{enabled:false,threadIds:[]}},{chatId:'b'}]);
 assert.equal(state.projectSessions.a,undefined);assert.equal(state.projectSessions.b,unapproved);
 assert.equal(state.topics.a.sessionId,null);assert.deepEqual(state.retiredContextSessions,[worker]);assert.equal(state.topics.a.pending.question,'ok');assert.equal(state.jobs.j.status,'queued');
});
