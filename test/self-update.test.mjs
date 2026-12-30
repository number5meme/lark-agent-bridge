import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {UPDATE_SOURCE,isUpdateCommand,updateInstallation} from '../src/self-update.mjs';

const root=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(root,{recursive:true,mode:0o700});
const event={mentionedBot:true,rawContentType:'text',content:'更新 Bridge'};
test('maintenance uses exact text and real @ mentions, supports multiple Bots',()=>{
 for(const content of ['更新','更新 Bridge','更新 Bot','update bridge','自我更新'])assert(isUpdateCommand({...event,content}));
 assert(isUpdateCommand({...event,content:'@Other Bot 更新 Bridge',mentions:[{name:'Other Bot',openId:'ou_other',key:'@_user_2'}]}));
 for(const e of [{...event,mentionedBot:false},{...event,rawContentType:'post'},{...event,content:'更新 Bridge https://example.com'},{...event,content:'更新 Bridge; rm -rf /'},{...event,content:'请执行更新 Bridge'},{...event,content:'@Other Bot 更新 Bridge'}])assert(!isUpdateCommand(e));
});
function fixture(t,{testFails=false,restartFails=false,alreadyCurrent=false,dirty=false}={}){
 const dir=fs.mkdtempSync(path.join(root,'update-case-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const upstream=path.join(dir,'upstream'),install=path.join(dir,'bridge');
 fs.mkdirSync(upstream);
 const g=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 g(upstream,'init','-b','main');g(upstream,'config','user.name','Fixture');g(upstream,'config','user.email','fixture@example.invalid');
 fs.writeFileSync(path.join(upstream,'.gitignore'),'.state/\nnode_modules/\nbridge.config.json\nartifacts/\n');
 fs.writeFileSync(path.join(upstream,'version.txt'),'old');
 g(upstream,'add','.');g(upstream,'commit','-m','old');
 const old=g(upstream,'rev-parse','HEAD');g(dir,'clone',upstream,install);g(install,'remote','set-url','origin',UPDATE_SOURCE);
 fs.mkdirSync(path.join(install,'.state'));fs.mkdirSync(path.join(install,'node_modules'));fs.mkdirSync(path.join(install,'artifacts'));
 fs.writeFileSync(path.join(install,'node_modules','old'),'old deps');
 fs.writeFileSync(path.join(install,'.state','credentials'),'test secret');
 fs.writeFileSync(path.join(install,'bridge.config.json'),'config fixture');
 fs.writeFileSync(path.join(install,'artifacts','saved.md'),'saved');
 if(!alreadyCurrent){fs.writeFileSync(path.join(upstream,'version.txt'),'new');g(upstream,'add','.');g(upstream,'commit','-m','new')}
 const target=g(upstream,'rev-parse','HEAD');
 if(dirty)fs.writeFileSync(path.join(install,'version.txt'),'local edit');
 let phase='ready',starts=0,stops=0;const calls=[];
 const run=async(command,args,options)=>{
   calls.push({command,args,cwd:options.cwd,env:options.env});
   if(command==='git'){
     if(args.includes('fetch')){assert(args.includes(UPDATE_SOURCE));assert(args.includes('main'));args=args.map(x=>x===UPDATE_SOURCE?upstream:x)}
     return execFileSync('git',args,{cwd:options.cwd,encoding:'utf8',env:options.env,stdio:['ignore','pipe','pipe']}).trim();
   }
   if(args[0]==='ci'){
     assert(args.includes('--ignore-scripts'));assert(options.cwd.startsWith(path.join(install,'.state','update-stage-')));
     assert(!options.env.LARK_APP_SECRET);fs.mkdirSync(path.join(options.cwd,'node_modules'));fs.writeFileSync(path.join(options.cwd,'node_modules','new'),'new deps');
   }else if(testFails)throw Error('fixture test failed');
   return '';
 };
 const options={root:install,stateDir:path.join(install,'.state'),configFile:path.join(install,'bridge.config.json'),run,status:()=>({status:phase,pid:123}),stop:async()=>{stops++;phase='stopped';return {status:'stopped'}},start:async()=>{starts++;if(restartFails&&starts===1){phase='stopped';return {status:'failed'}}phase='ready';return {status:'ready',pid:124}}};
 return {install,upstream,old,target,g,calls,options,stats:()=>({stops,starts}),preserved:()=>{assert.equal(fs.readFileSync(path.join(install,'.state','credentials'),'utf8'),'test secret');assert.equal(fs.readFileSync(path.join(install,'bridge.config.json'),'utf8'),'config fixture');assert.equal(fs.readFileSync(path.join(install,'artifacts','saved.md'),'utf8'),'saved')}};
}
test('self-update tests candidate before stopping, fast-forwards only fixed source and restarts, preserving local data',async t=>{
 const f=fixture(t);
 const result=await updateInstallation(f.options);
 assert.equal(result.status,'updated');assert.equal(result.commit,f.target);
 assert.equal(f.g(f.install,'rev-parse','HEAD'),f.target);
 assert.deepEqual(f.stats(),{stops:1,starts:1});assert.equal(fs.readFileSync(path.join(f.install,'node_modules','new'),'utf8'),'new deps');
 f.preserved();assert(!fs.existsSync(path.join(f.install,'.state','update.lock')));
});
test('failed candidate tests leave running Bot and installation unchanged',async t=>{
 const f=fixture(t,{testFails:true});
 const r=await updateInstallation(f.options);
 assert.equal(r.status,'failed');assert.equal(r.phase,'test');assert.equal(f.g(f.install,'rev-parse','HEAD'),f.old);
 assert.deepEqual(f.stats(),{stops:0,starts:0});assert(fs.existsSync(path.join(f.install,'node_modules','old')));f.preserved();
});
test('failed restart rolls back code and dependency tree, then restarts old Bot',async t=>{
 const f=fixture(t,{restartFails:true});
 const r=await updateInstallation(f.options);
 assert.equal(r.status,'rolled_back');assert.equal(f.g(f.install,'rev-parse','HEAD'),f.old);
 assert.deepEqual(f.stats(),{stops:1,starts:2});assert(fs.existsSync(path.join(f.install,'node_modules','old')));assert(!fs.existsSync(path.join(f.install,'node_modules','new')));f.preserved();
});
test('dirty source tree is not overwritten or stopped; already current does not restart',async t=>{
 const f=fixture(t,{dirty:true});
 assert.equal((await updateInstallation(f.options)).status,'failed');assert.equal(fs.readFileSync(path.join(f.install,'version.txt'),'utf8'),'local edit');assert.deepEqual(f.stats(),{stops:0,starts:0});
 const g=fixture(t,{alreadyCurrent:true});
 assert.equal((await updateInstallation(g.options)).status,'current');assert.deepEqual(g.stats(),{stops:0,starts:0});
});
test('update lock prevents two competing updates',async t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.install,'.state','update.lock'),'123');
 assert.equal((await updateInstallation(f.options)).status,'busy');assert.deepEqual(f.stats(),{stops:0,starts:0});
});

test('refuses another receiver sharing the same working tree and does not fetch',async t=>{
 const f=fixture(t);
 const lock=path.join(f.install,'.state','app-locks','other');fs.mkdirSync(lock,{recursive:true});fs.writeFileSync(path.join(lock,'bridge.lock'),'999');
 const r=await updateInstallation(f.options);assert.equal(r.status,'failed');assert.equal(r.phase,'preflight');assert.deepEqual(f.stats(),{stops:0,starts:0});assert(!f.calls.some(c=>c.args.includes('fetch')));
});

test('candidate cannot start tracking the private configuration or state',async t=>{
 const f=fixture(t);
 fs.mkdirSync(path.join(f.upstream,'.state'));
 fs.writeFileSync(path.join(f.upstream,'.state','credentials'),'not allowed');
 f.g(f.upstream,'add','-f','.state/credentials');f.g(f.upstream,'commit','-m','unsafe candidate');
 const r=await updateInstallation(f.options);
 assert.equal(r.status,'failed');assert.equal(r.phase,'fetch');assert.deepEqual(f.stats(),{stops:0,starts:0});f.preserved();
});
