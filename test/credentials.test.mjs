import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {storedSecret,saveSecret,resolveSecret} from '../src/credentials.mjs';
import {LarkTransport} from '../src/lark.mjs';
const base=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(base,{recursive:true,mode:0o700});
const config={appId:'cli_fixture_one',domain:'https://open.larksuite.com'};
const fake='fixture-secret-123';
function fixture(t){const dir=fs.mkdtempSync(path.join(base,'credential-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir}
test('credential is saved once, private, scoped to app and domain, and rotated explicitly',t=>{
  const root=fixture(t);
  assert.equal(storedSecret(config,root),null);
  assert.throws(()=>resolveSecret(config,{},root),/credentials/);
  saveSecret(config,fake,{root});
  const file=path.join(root,'.state/credentials/lark-cli_fixture_one.json');
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.equal(resolveSecret(config,{},root),fake);
  assert.equal(resolveSecret(config,{LARK_APP_SECRET:'old-env'},root),fake);
  assert.equal(resolveSecret({...config,appId:'cli_fixture_two'},{LARK_APP_SECRET:'fallback'},root),'fallback');
  assert.equal(storedSecret({...config,appId:'cli_fixture_two'},root),null);
  assert.equal(storedSecret({...config,domain:'https://open.feishu.cn'},root),null);
  assert.throws(()=>saveSecret(config,'new-key',{root}),/EEXIST/);
  assert.equal(storedSecret(config,root),fake);
  saveSecret(config,'new-key',{root,replace:true});
  assert.equal(storedSecret(config,root),'new-key');
  fs.chmodSync(file,0o644);assert.throws(()=>storedSecret(config,root),/private/);
});
test('credential path rejects symlink and invalid app IDs',t=>{
  const root=fixture(t);fs.mkdirSync(path.join(root,'.state'));
  fs.symlinkSync(projectRoot,path.join(root,'.state/credentials'),'dir');
  assert.throws(()=>saveSecret(config,fake,{root}),/Symlink/);
  assert.throws(()=>saveSecret({...config,appId:'../outside'},fake,{root}),/appId/);
});
test('credentials CLI saves existing env once, then no input, does not expose key',t=>{
  const root=fixture(t);const appId='cli_test_'+path.basename(root).replace(/[^a-zA-Z0-9]/g,'');
  const c={...config,appId};const file=path.join(root,'bridge.config.json');
  fs.writeFileSync(file,JSON.stringify(c));
  const credentialFile=path.join(projectRoot,'.state/credentials/lark-'+appId+'.json');
  t.after(()=>fs.rmSync(credentialFile,{force:true}));
  const env={...process.env};delete env.LARK_APP_SECRET;
  const invoke=e=>spawnSync(process.execPath,['src/cli.mjs','credentials',file],{cwd:projectRoot,env:e,encoding:'utf8'});
  const first=invoke({...env,LARK_APP_SECRET:fake});
  assert.equal(first.status,0,first.stderr);assert.ok(!first.stdout.includes(fake)&&!first.stderr.includes(fake));
  const second=invoke(env);assert.equal(second.status,0,second.stderr);assert.match(second.stdout,/already saved/);
  assert.equal(resolveSecret(c,env),fake);
});
test('REST discovery validates pages and exposes only names and IDs without connecting websocket',async()=>{
  const rt=Object.create(LarkTransport.prototype);
  rt.channel={rawClient:{im:{v1:{
    chat:{list:async ({params})=>params.page_token?{code:0,data:{items:[{chat_id:'oc_two',name:'Two'}],has_more:false}}:{code:0,data:{items:[{chat_id:'oc_one',name:'One',extra:'private'}],has_more:true,page_token:'p2'}}},
    chatMembers:{get:async ({path})=>({code:0,data:{items:[{member_id:'ou_test',name:path.chat_id,tenant_key:'private'}]}})}
  }},request:async()=>({code:0,bot:{open_id:'ou_bot',app_name:'Test Bot'}})}};
  assert.deepEqual(await rt.identity(),{openId:'ou_bot',name:'Test Bot'});
  assert.deepEqual(await rt.discover(),[{id:'oc_one',name:'One'},{id:'oc_two',name:'Two'}]);
  assert.deepEqual(await rt.discover('oc_one'),[{id:'ou_test',name:'oc_one'}]);
  rt.channel.rawClient.im.v1.chat.list=async()=>({code:999,data:{}});
  await assert.rejects(rt.discover(),/Lark API error 999/);
});
