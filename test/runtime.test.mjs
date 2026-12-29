import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
const testRoot=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(testRoot,{recursive:true,mode:0o700});
import path from 'node:path';
import {makeRuntime} from '../src/runtime.mjs';
const ctx={project:{workspace:'/tmp',name:'Fixture',role:'Backend'},message:{content:'What is the fixture?'},history:[],directory:[]};
test('native Codex invocation uses bridge-owned dedicated home, read-only and validates JSONL',async t=>{
  const dir=fs.mkdtempSync(path.join(testRoot,'bridge-runtime-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const fake=path.join(dir,'codex');
  fs.writeFileSync(fake,`#!/usr/bin/env node
const argv=process.argv.slice(2);
if(!argv.includes('read-only')||!argv.includes('never')||!process.env.CODEX_HOME||process.env.LARK_APP_SECRET)process.exit(2);
let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
if(!input.includes('Fixture'))process.exit(3);
const id='12345678-1234-1234-1234-123456789abc';
if(argv.includes('resume')&&!argv.includes(id))process.exit(4);
for(const e of [{type:'thread.started',thread_id:id},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify({kind:'answer',text:'fixture',target:''})}},{type:'turn.completed'}])console.log(JSON.stringify(e));
});`,{mode:0o700});
  const rt=makeRuntime({runtime:{type:'codex',command:fake,timeoutSeconds:5}},dir);
  const first=await rt.run(ctx);assert.equal(first.result.text,'fixture');
  const next=await rt.run({...ctx,sessionId:first.sessionId});assert.equal(next.sessionId,first.sessionId);
  await assert.rejects(rt.run({...ctx,sessionId:'--last'}),/Invalid bridge-owned/);
});
test('generic command adapter receives JSON protocol, does not inherit Lark secrets',async t=>{
  const dir=fs.mkdtempSync(path.join(testRoot,'bridge-command-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const fake=path.join(dir,'adapter.mjs');
  fs.writeFileSync(fake,`let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const r=JSON.parse(input);if(r.version!==1||r.readOnly!==true||process.env.LARK_APP_SECRET||process.cwd()!==r.storageDir||process.env.HOME!==r.storageDir)process.exit(2);console.log(JSON.stringify({sessionId:r.sessionId??'new',result:{kind:'answer',text:'ok',target:''}}))});`);
  const rt=makeRuntime({runtime:{type:'command',command:process.execPath,args:[fake],timeoutSeconds:5}},dir);
  const first=await rt.run(ctx);assert.equal(first.sessionId,'new');
  assert.equal((await rt.run({...ctx,sessionId:'new'})).result.kind,'answer');
});
