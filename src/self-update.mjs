import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {confinedPath} from './project-path.mjs';
import {botStatus,stopBackground,launchBackground} from './daemon.mjs';

export const UPDATE_SOURCE='https://github.com/number5meme/lark-agent-bridge.git';
const exec=promisify(execFile),shaPattern=/^[a-f0-9]{40}$/;
const idPattern=/^(?:oc|om|ou)_[A-Za-z0-9_-]{3,128}$/;

// Only a literal text maintenance action with a real mention can trigger this.
// SDK strips this bot's @ token. Strip other *actual* mentions for multi-Bot updates.
export function isUpdateCommand(raw){
  if(raw.mentionedBot!==true||raw.rawContentType!=='text'||typeof raw.content!=='string')return false;
  let text=raw.content;
  for(const m of Array.isArray(raw.mentions)?raw.mentions:[]){
    if(!m?.openId)continue;
    for(const token of [m.name?'@'+m.name:null,m.key].filter(x=>typeof x==='string'&&x.startsWith('@')&&x.length>1))text=text.split(token).join(' ');
  }
  text=text.normalize('NFKC').trim().replace(/\s+/g,' ');
  return /^(?:更新|更新\s*(?:Bridge|Bot|Lark Agent Bridge)|自我更新|update\s+(?:bridge|bot|lark agent bridge))$/i.test(text);
}
function safeEnv(){
  return Object.fromEntries(['PATH','HOME','USER','LOGNAME','SystemRoot','USERPROFILE','LANG','LC_ALL','TMPDIR','TEMP','TMP','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
}
export async function launchUpdate(root,configFile,message){
  for(const id of [message.chatId,message.messageId,message.senderId])if(typeof id!=='string'||!idPattern.test(id))throw Error('Invalid update request ID');
  const dir=confinedPath(root,'.state');fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const log=confinedPath(dir,'update.log');
  const fd=fs.openSync(log,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_APPEND|(fs.constants.O_NOFOLLOW??0),0o600);
  let child;
  try{
    // No arguments derived from chat text. The runner starts a fixed update protocol.
    child=spawn(process.execPath,[fileURLToPath(new URL('./update-runner.mjs',import.meta.url)),configFile,message.chatId,message.messageId,message.senderId],{cwd:root,detached:true,windowsHide:true,stdio:['ignore',fd,fd],shell:false,env:process.env});
  }finally{fs.closeSync(fd)}
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
  child.unref();
}
function singleReceiver(root,allowedPid){
  const dir=confinedPath(root,'.state/app-locks');if(!fs.existsSync(dir))return;
  for(const row of fs.readdirSync(dir,{withFileTypes:true})){
    if(!row.isDirectory())throw Error('Unverified app lock');
    const file=confinedPath(root,path.join('.state','app-locks',row.name,'bridge.lock'));
    if(!fs.existsSync(file))continue;
    const pid=Number(fs.readFileSync(file,'utf8').trim());
    if(pid!==allowedPid)throw Error('Another receiver shares this installation');
  }
}
function acquireUpdateLock(root){
  const file=confinedPath(root,'.state/update.lock');let fd;
  try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,String(process.pid))}
  catch(e){if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(file)}throw Error('Update already running or previous update lock needs local review')}
  return ()=>{fs.closeSync(fd);fs.unlinkSync(file)};
}
const ensure=condition=>{if(!condition)throw Error('Update precondition not met')};
const defaultRun=async(command,args,options)=>{const r=await exec(command,args,{...options,encoding:'utf8',maxBuffer:4*1024*1024,timeout:options.timeout??120000,windowsHide:true});return r.stdout.trim()};

// Only the fixed repository and main branch are accepted by the production runner.
// Injectable run/lifecycle functions exist for local offline tests, not group input.
export async function updateInstallation({root,stateDir,configFile,run=defaultRun,status=()=>botStatus(stateDir),stop=()=>stopBackground(stateDir,{timeoutMs:930000,drainCurrent:true}),start=()=>launchBackground(stateDir,process.execPath,[path.join(root,'src','cli.mjs'),'start',configFile],{cwd:root,timeoutMs:45000}),checkReceivers=singleReceiver}){
  fs.mkdirSync(confinedPath(root,'.state'),{recursive:true,mode:0o700});
  let release;
  try{release=acquireUpdateLock(root)}catch{return {status:'busy'}}
  let temporary,stage,oldHead,target,oldDeps,newDeps=false,merged=false,stopped=false,keepBackup=false,phase='preflight';
  const env=safeEnv();
  const gitEnv={...env,GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'};
  const git=(args,cwd=root)=>run('git',['-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'),'-c','protocol.ext.allow=never','-c','http.sslVerify=true',...args],{cwd,env:gitEnv});
  const clean=async()=>!(await git(['status','--porcelain','--untracked-files=normal']));
  const current=async()=>await git(['rev-parse','HEAD']);
  let deps;
  try{
    deps=confinedPath(root,'node_modules');
    const verified=status();
    ensure(verified.status==='ready'&&Number.isSafeInteger(verified.pid));
    checkReceivers(root,verified.pid);
    ensure(fs.realpathSync(await git(['rev-parse','--show-toplevel']))===fs.realpathSync(root));
    ensure(await git(['branch','--show-current'])==='main');
    const origin=await git(['remote','get-url','origin']);
    ensure(origin===UPDATE_SOURCE||origin===UPDATE_SOURCE.slice(0,-4));
    ensure(await clean());
    oldHead=await current();ensure(shaPattern.test(oldHead));
    phase='fetch';
    await git(['fetch','--no-tags','--no-recurse-submodules',UPDATE_SOURCE,'main']);
    target=await git(['rev-parse','FETCH_HEAD']);ensure(shaPattern.test(target));
    if(target===oldHead)return {status:'current',commit:oldHead};
    await git(['merge-base','--is-ancestor',oldHead,target]);
    const candidateFiles=(await git(['ls-tree','-r','-z','--name-only',target])).split('\0');
    ensure(!candidateFiles.some(file=>/^(?:node_modules|\.state|artifacts)(?:\/|$)|^bridge\.config\.json$|^\.env(?:\.|$)/i.test(file)&&file!=='.env.example'));
    // Test the candidate in a temporary worktree inside this installation.
    phase='test';
    temporary=fs.mkdtempSync(confinedPath(root,'.state/update-stage-'));
    stage=path.join(temporary,'candidate');
    await git(['worktree','add','--detach',stage,target]);
    const home=path.join(temporary,'home'),cache=path.join(temporary,'npm-cache');
    fs.mkdirSync(home,{mode:0o700});fs.mkdirSync(cache,{mode:0o700});
    const testEnv={...env,HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:cache,TMPDIR:temporary,TMP:temporary,TEMP:temporary,npm_config_cache:cache,npm_config_userconfig:path.join(home,'.npmrc')};
    // On Windows a .cmd shim cannot be invoked securely without a shell.
    // Invoke the existing Node installation's npm CLI JS directly instead.
    const windows=process.platform==='win32',npm=windows?process.execPath:'npm';
    const npmPrefix=windows?[path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js')]:[];
    if(windows)ensure(fs.existsSync(npmPrefix[0]));
    await run(npm,[...npmPrefix,'ci','--ignore-scripts','--cache',cache,'--no-audit','--no-fund'],{cwd:stage,env:testEnv,timeout:180000});
    await run(npm,[...npmPrefix,'test'],{cwd:stage,env:testEnv,timeout:180000});
    ensure(fs.lstatSync(path.join(stage,'node_modules')).isDirectory());
    phase='stop';
    ensure(await current()===oldHead&&await clean());
    const beforeStop=status();ensure(beforeStop.status==='ready'&&beforeStop.pid===verified.pid);
    checkReceivers(root,verified.pid);
    ensure((await stop()).status==='stopped');stopped=true;
    checkReceivers(root,undefined);
    phase='apply';
    ensure(await current()===oldHead&&await clean());
    await git(['merge','--ff-only','--no-edit','--no-overwrite-ignore',target]);merged=true;
    ensure(await current()===target&&await clean());
    // A tested dependency tree replaces the old tree atomically on the same volume.
    if(fs.existsSync(deps)){oldDeps=path.join(temporary,'previous-node_modules');fs.renameSync(deps,oldDeps)}
    fs.renameSync(path.join(stage,'node_modules'),deps);newDeps=true;
    phase='restart';
    const ready=await start();
    if(ready.status!=='ready')throw Error('Updated receiver did not confirm readiness');
    return {status:'updated',commit:target,previous:oldHead};
  }catch{
    // Do not overwrite local modifications or a different running process.
    if(stopped){
      try{
        const now=status();
        if(now.status!=='stopped')ensure((await stop()).status==='stopped');
        if(merged){
          ensure(await current()===target&&await clean());
          await git(['reset','--keep',oldHead]);
          ensure(await current()===oldHead&&await clean());
        }
        if(newDeps)fs.renameSync(deps,path.join(temporary,'failed-node_modules'));
        if(oldDeps)fs.renameSync(oldDeps,deps);
        const restored=await start();
        return {status:restored.status==='ready'?'rolled_back':'restart_failed',phase,commit:oldHead};
      }catch{keepBackup=true;return {status:'recovery_needed',phase,commit:oldHead}}
    }
    return {status:'failed',phase,commit:oldHead};
  }finally{
    if(stage&&fs.existsSync(stage)){
      try{await git(['worktree','remove','--force',stage])}catch{keepBackup=true}
    }
    if(temporary&&!keepBackup)fs.rmSync(temporary,{recursive:true,force:true});
    release();
  }
}
