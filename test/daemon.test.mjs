import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {State} from '../src/state.mjs';
import {pathToFileURL} from 'node:url';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {botStatus,launchBackground,stopBackground,clearDeadLock,workerControl,acquireAppLock} from '../src/daemon.mjs';
const base=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(base,{recursive:true,mode:0o700});
function fixture(t){const dir=fs.mkdtempSync(path.join(base,'daemon-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir}
test('background worker starts once and graceful stop preserves state',async t=>{
  const dir=fixture(t), worker=path.join(dir,'worker.mjs');
  fs.writeFileSync(worker,`import {State} from ${JSON.stringify(pathToFileURL(path.join(projectRoot,'src/state.mjs')).href)};import {workerControl} from ${JSON.stringify(pathToFileURL(path.join(projectRoot,'src/daemon.mjs')).href)};
const state=new State(${JSON.stringify(dir)});state.data.fixture='keep';state.save();const control=workerControl(${JSON.stringify(dir)},()=>{control.close();state.close()});control.ready();`);
  assert.equal(botStatus(dir).status,'stopped');
  try{
    const started=await launchBackground(dir,process.execPath,[worker],{cwd:dir,timeoutMs:5000});
    assert.equal(started.status,'ready');
    const again=await launchBackground(dir,process.execPath,[worker],{cwd:dir,timeoutMs:5000});
    assert.equal(again.pid,started.pid);
    assert.equal((await stopBackground(dir,{timeoutMs:5000})).status,'stopped');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'state.json'),'utf8')).fixture,'keep');
    assert.equal((await stopBackground(dir)).status,'stopped');
  }finally{await stopBackground(dir,{timeoutMs:5000})}
});
test('no killing unrelated or unverified process lock, remove only verified dead lock',async t=>{
  const dir=fixture(t),lock=path.join(dir,'bridge.lock');
  fs.writeFileSync(lock,String(process.pid));
  assert.equal(botStatus(dir).status,'active-unmanaged');
  assert.equal((await stopBackground(dir)).status,'active-unmanaged');
  assert.equal(clearDeadLock(dir),false);
  fs.writeFileSync(lock,'999999999');
  assert.equal(botStatus(dir).staleLock,true);
  assert.equal(clearDeadLock(dir),true);
  assert.equal(botStatus(dir).status,'stopped');
});

test('health state reflects WebSocket reconnecting and recovery while worker is alive',async t=>{
 const dir=fixture(t),state=new State(dir);let connection='connected';
 const control=workerControl(dir,()=>{}, {connectionState:()=>connection});
 try{
   control.ready();assert.equal(botStatus(dir).status,'ready');
   connection='reconnecting';await delay(600);assert.equal(botStatus(dir).status,'reconnecting');
   connection='failed';await delay(600);assert.equal(botStatus(dir).status,'disconnected');
   connection='connected';await delay(600);assert.equal(botStatus(dir).status,'ready');
 }finally{control.close();state.close()}
});

test('the same Lark app cannot start a second receiver in another state directory',t=>{
 const dir=fixture(t),id='cli_test_app',domain='https://open.larksuite.com';
 const release=acquireAppLock(dir,id,domain);
 try{
  assert.throws(()=>acquireAppLock(dir,id,domain),/already has a receiver/);
  const other=acquireAppLock(dir,'cli_other_app',domain);other();
 }finally{release()}
 const next=acquireAppLock(dir,id,domain);next();
});
