import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {confinedPath} from './project-path.mjs';

function read(dir,name){
  try{return fs.readFileSync(confinedPath(dir,name),'utf8')}
  catch(e){if(e.code==='ENOENT')return null;throw e}
}
function json(dir,name){const s=read(dir,name);return s===null?null:JSON.parse(s)}
function write(dir,name,value){
  const file=confinedPath(dir,name),tmp=confinedPath(dir,randomUUID()+'.tmp');
  try{fs.writeFileSync(tmp,JSON.stringify(value),{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}
  finally{try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}}
}
function remove(dir,name){
  try{fs.unlinkSync(confinedPath(dir,name))}catch(e){if(e.code!=='ENOENT')throw e}
}
function liveness(pid){
  if(!Number.isSafeInteger(pid)||pid<=0)return 'unknown';
  try{process.kill(pid,0);return 'alive'}catch(e){return e.code==='ESRCH'?'dead':'unknown'}
}
function lock(dir){
  const file=confinedPath(dir,'bridge.lock');
  try{const stat=fs.statSync(file);const raw=fs.readFileSync(file,'utf8').trim();return {file,pid:/^[1-9][0-9]*$/.test(raw)?Number(raw):null,stat}}
  catch(e){if(e.code==='ENOENT')return null;throw e}
}
export function botStatus(dir){
  if(!fs.existsSync(dir))return {status:'stopped'};
  const l=lock(dir);
  if(!l)return {status:'stopped'};
  const live=liveness(l.pid);
  if(live==='dead')return {status:'stopped',staleLock:true};
  if(live!=='alive')return {status:'unknown',reason:'Cannot verify process'};
  const ctl=json(dir,'bot-control.json');
  if(!ctl||ctl.pid!==l.pid||typeof ctl.token!=='string')return {status:'active-unmanaged',pid:l.pid};
  if(!Number.isFinite(ctl.heartbeat)||Date.now()-ctl.heartbeat>40000)return {status:'unknown',pid:l.pid,reason:'Worker heartbeat is stale'};
  return {status:ctl.phase,pid:l.pid,startedAt:ctl.startedAt};
}
export function clearDeadLock(dir){
  const l=lock(dir);
  if(!l||liveness(l.pid)!=='dead')return false;
  // Never unlink an active or unverified process lock.
  const later=lock(dir);
  if(!later||later.pid!==l.pid||later.stat.ino!==l.stat.ino||later.stat.mtimeMs!==l.stat.mtimeMs)return false;
  fs.unlinkSync(l.file);return true;
}
export function workerControl(dir,onStop,{connectionState}={}){
  const token=randomUUID(),pid=process.pid,startedAt=new Date().toISOString();
  let phase='starting',lastHeartbeat=0;
  const update=next=>{phase=next;lastHeartbeat=Date.now();write(dir,'bot-control.json',{pid,token,phase,startedAt,heartbeat:lastHeartbeat})};
  update('starting');
  let stopping=false;
  const poll=setInterval(()=>{
    try{
      if(connectionState&&!stopping&&['ready','reconnecting','disconnected'].includes(phase)){
        const connection=connectionState();
        const next=connection==='connected'?'ready':(['connecting','reconnecting'].includes(connection)?'reconnecting':'disconnected');
        if(next!==phase)update(next);
      }
      if(Date.now()-lastHeartbeat>10000)update(phase);
      const q=json(dir,'bot-stop.json');
      if(q?.token===token&&!stopping){stopping=true;update('stopping');Promise.resolve(onStop({drainCurrent:q.drainCurrent===true})).catch(()=>console.error('Bot shutdown failed'))}
    }catch{console.error('Bot control check failed')}
  },500);
  // A live control loop keeps the lightweight receiver running until asked to stop.
  return {
    ready(){if(!stopping)update('ready')},
    stopping(){if(!stopping){stopping=true;update('stopping')}},
    close(){
      clearInterval(poll);
      if(json(dir,'bot-control.json')?.token===token)remove(dir,'bot-control.json');
      if(json(dir,'bot-stop.json')?.token===token)remove(dir,'bot-stop.json');
    }
  }
}
export async function launchBackground(dir,command,args,{cwd,env=process.env,timeoutMs=45000}={}){
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  let status=botStatus(dir);
  if(status.status!=='stopped')return status;
  if(status.staleLock){clearDeadLock(dir);if(lock(dir))return botStatus(dir)}
  const log=confinedPath(dir,'bridge.log');
  const fd=fs.openSync(log,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_APPEND|(fs.constants.O_NOFOLLOW??0),0o600);
  let child;
  try{child=spawn(command,args,{cwd,env,detached:true,windowsHide:true,stdio:['ignore',fd,fd],shell:false})}
  finally{fs.closeSync(fd)}
  let error=false,exited=false;
  child.on('error',()=>{error=true});
  child.on('exit',()=>{exited=true});
  child.unref();
  const deadline=Date.now()+timeoutMs;
  do{
    await delay(150);
    status=botStatus(dir);
    if(status.status==='ready')return status;
    if(error||exited)return status.status==='stopped'?{status:'failed',reason:'Worker exited; inspect bridge.log locally'}:status;
  }while(Date.now()<deadline);
  return status.status==='stopped'?{status:'unknown',reason:'Startup not confirmed; inspect bridge.log locally'}:status;
}
export async function stopBackground(dir,{timeoutMs=30000,drainCurrent=false}={}){
  const status=botStatus(dir);
  if(status.status==='stopped'){if(status.staleLock)clearDeadLock(dir);return botStatus(dir)}
  if(!['starting','ready','reconnecting','disconnected','stopping'].includes(status.status))return {...status,reason:'Cannot safely stop an unmanaged or unverified process; use its original terminal'};
  const ctl=json(dir,'bot-control.json');
  if(ctl?.pid!==status.pid||typeof ctl.token!=='string')return botStatus(dir);
  write(dir,'bot-stop.json',{token:ctl.token,drainCurrent});
  const deadline=Date.now()+timeoutMs;
  do{
    await delay(150);
    const now=botStatus(dir);
    if(now.status==='stopped')return now;
    if(now.pid!==status.pid)return {...now,reason:'A different process is now running'};
  }while(Date.now()<deadline);
  return {status:'stopping',pid:status.pid,reason:'Shutdown not yet confirmed'};
}

// A single Lark app must not create multiple WebSocket receivers, even when
// this installation has several instance configs/state directories.
export function acquireAppLock(root,appId,domain){
  if(!/^cli_[A-Za-z0-9_-]{3,128}$/.test(appId)||!['https://open.larksuite.com','https://open.feishu.cn'].includes(domain))throw Error('Invalid app lock identity');
  const dir=confinedPath(root,'.state/app-locks/'+(domain.includes('larksuite')?'lark':'feishu')+'-'+appId);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(lock(dir))clearDeadLock(dir);
  let fd;
  try{fd=fs.openSync(confinedPath(dir,'bridge.lock'),'wx',0o600);fs.writeFileSync(fd,String(process.pid))}
  catch(e){if(fd!==undefined){fs.closeSync(fd);remove(dir,'bridge.lock')}if(e.code==='EEXIST')throw Error('Lark app already has a receiver in this installation');throw e}
  return ()=>{if(fd===undefined)return;fs.closeSync(fd);fd=undefined;remove(dir,'bridge.lock')};
}
