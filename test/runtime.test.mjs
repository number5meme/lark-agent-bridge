import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
const testRoot=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(testRoot,{recursive:true,mode:0o700});
import path from 'node:path';
import {makeRuntime} from '../src/runtime.mjs';
const ctx={project:{workspace:'/tmp',name:'Fixture',role:'Backend'},message:{content:'What is the fixture?'},history:[],directory:[]};
for(const authMode of ['existing','isolated'])test('native Codex '+authMode+' authentication, independent sessions and read-only JSONL',async t=>{
  const dir=fs.mkdtempSync(path.join(testRoot,'bridge-runtime-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const fake=path.join(dir,'codex');
  fs.writeFileSync(fake,`#!/usr/bin/env node
import fs from 'node:fs';
const argv=process.argv.slice(2);
const schema=JSON.parse(fs.readFileSync(argv[argv.indexOf('--output-schema')+1],'utf8'));
if(!schema.required.includes('artifacts'))process.exit(7);
if(!argv.includes('read-only')||!argv.includes('never')||process.env.LARK_APP_SECRET)process.exit(2);
if(process.env.CODEX_HOME!==${JSON.stringify(authMode==='isolated'?path.join(dir,'codex-home'):process.env.CODEX_HOME)}||argv.includes('cli_auth_credentials_store="file"')!==${authMode==='isolated'})process.exit(5);
if(!argv.includes('resume')&&argv.includes('12345678-1234-1234-1234-123456789abc'))process.exit(6);
let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
if(!input.includes('Fixture'))process.exit(3);
const id='12345678-1234-1234-1234-123456789abc';
if(argv.includes('resume')&&!argv.includes(id))process.exit(4);
for(const e of [{type:'thread.started',thread_id:id},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify({kind:'answer',text:'fixture',target:'',artifacts:[{name:'Report.md',encoding:'utf8',content:'# Fixture'}]})}},{type:'turn.completed'}])console.log(JSON.stringify(e));
});`,{mode:0o700});
  const rt=makeRuntime({runtime:{type:'codex',command:fake,timeoutSeconds:5,...(authMode==='isolated'?{authMode}:{})}},dir);
  assert.equal(fs.existsSync(path.join(dir,'codex-home')),authMode==='isolated');
  const first=await rt.run(ctx);assert.equal(first.result.text,'fixture');assert.equal(first.result.artifacts[0].name,'Report.md');
  const next=await rt.run({...ctx,sessionId:first.sessionId});assert.equal(next.sessionId,first.sessionId);
  await assert.rejects(rt.run({...ctx,sessionId:'--last'}),/Invalid bridge-owned/);
});
for(const authMode of ['existing','isolated'])test('generic command '+authMode+' credentials, local storage and no Lark secrets',async t=>{
  const dir=fs.mkdtempSync(path.join(testRoot,'bridge-command-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const fake=path.join(dir,'adapter.mjs');
  fs.writeFileSync(fake,`let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const r=JSON.parse(input);if(r.version!==1||r.readOnly!==true||process.env.LARK_APP_SECRET||process.cwd()!==r.storageDir||r.authMode!==${JSON.stringify(authMode)}||process.env.HOME!==${JSON.stringify(authMode==='existing'?process.env.HOME:path.join(dir,'adapter-home'))})process.exit(2);console.log(JSON.stringify({sessionId:r.sessionId??'new',result:{kind:'answer',text:'ok',target:''}}))});`);
  const rt=makeRuntime({runtime:{type:'command',command:process.execPath,args:[fake],timeoutSeconds:5,...(authMode==='isolated'?{authMode}:{})}},dir);
  const first=await rt.run(ctx);assert.equal(first.sessionId,'new');
  assert.equal((await rt.run({...ctx,sessionId:'new'})).result.kind,'answer');
});

test('Codex exposes the new session before a failing turn finishes',async t=>{
  const dir=fs.mkdtempSync(path.join(testRoot,'failed-runtime-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const fake=path.join(dir,'codex'),id='12345678-1234-1234-1234-123456789abc';
  fs.writeFileSync(fake,`#!/usr/bin/env node
console.log(JSON.stringify({type:'thread.started',thread_id:${JSON.stringify(id)}}));
process.exitCode=1;`,{mode:0o700});
  const rt=makeRuntime({runtime:{type:'codex',command:fake,timeoutSeconds:5}},dir);
  let captured;await assert.rejects(rt.run(ctx,{onSession:id=>{captured=id}}));
  assert.equal(captured,id);
});
