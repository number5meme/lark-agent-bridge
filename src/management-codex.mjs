import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

export const threadIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function nativeEnv(binding){
  const env=Object.fromEntries(['PATH','HOME','USER','LOGNAME','SystemRoot','USERPROFILE','LANG','LC_ALL','TMPDIR','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  if(binding.codexHome)env.CODEX_HOME=binding.codexHome;
  else if(process.env.CODEX_HOME)env.CODEX_HOME=process.env.CODEX_HOME;
  return env;
}
function validateThread(t,id,excluded=[],cwd){
  if(!t||typeof t.id!=='string'||t.id.toLowerCase()!==id.toLowerCase()||t.ephemeral||excluded.includes(id.toLowerCase())||typeof t.cwd!=='string'||!path.isAbsolute(t.cwd)||typeof t.path==='string'&&t.path.split(/[\\/]/).includes('archived_sessions')||typeof t.preview==='string'&&/^You are the .{1,300} collaboration agent for /s.test(t.preview))throw Error('Management thread is missing, archived or ineligible');
  const actual=fs.realpathSync(t.cwd);
  if(cwd&&actual!==fs.realpathSync(cwd))throw Error('Management thread workspace changed');
  return actual;
}
async function appServer(opts,fn){
  const cp=spawn(opts.command,['app-server','--listen','stdio://','--log-dir',opts.logDir],{cwd:opts.cwd,env:opts.env??nativeEnv(opts),stdio:['pipe','pipe','ignore'],shell:false});
  const lines=createInterface({input:cp.stdout,crlfDelay:Infinity});
  let id=0,closed=false,bytes=0;
  const pending=new Map(),completed=new Map(),waiters=new Map();
  const close=()=>{if(closed)return;closed=true;const error=Error('Management API unavailable');for(const p of pending.values())p.reject(error);for(const w of waiters.values())w.reject(error);pending.clear();waiters.clear();cp.kill('SIGTERM')};
  const timer=setTimeout(close,opts.timeoutMs??90000);timer.unref();
  cp.on('error',close);cp.on('exit',close);cp.stdin.on('error',close);
  cp.stdout.on('data',x=>{bytes+=x.length;if(bytes>4_000_000)close()});
  lines.on('line',line=>{
    if(closed||!line.trim())return;
    let m;try{m=JSON.parse(line)}catch{close();return}
    // Never approve external actions, MCP requests or interactive tool calls.
    if(m.method&&m.id!==undefined){close();return}
    if(m.method==='item/started'&&['commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','collabToolCall','collabAgentToolCall'].includes(m.params?.item?.type)){close();return}
    if(m.method==='turn/completed'&&m.params?.threadId&&m.params?.turn?.id){
      const key=m.params.threadId+':'+m.params.turn.id;completed.set(key,m.params.turn);
      const waiter=waiters.get(key);if(waiter){waiters.delete(key);waiter.resolve(m.params.turn)}
      return;
    }
    const p=pending.get(m.id);if(!p)return;pending.delete(m.id);
    if(m.error||!Object.hasOwn(m,'result'))p.reject(Error('Management API rejected the request'));
    else p.resolve(m.result);
  });
  const request=(method,params)=>new Promise((resolve,reject)=>{
    if(closed){reject(Error('Management API closed'));return}
    const n=++id;pending.set(n,{resolve,reject});cp.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');
  });
  const waitTurn=(threadId,turnId)=>new Promise((resolve,reject)=>{
    const key=threadId+':'+turnId;if(completed.has(key)){resolve(completed.get(key));return}
    if(closed){reject(Error('Management API closed'));return}
    waiters.set(key,{resolve,reject});
  });
  try{
    await request('initialize',{clientInfo:{name:'lark-agent-bridge-management',title:'Lark Agent Bridge Management',version:'0.1.0'},capabilities:{}});
    cp.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'initialized'})+'\n');
    return await fn(request,waitTurn);
  }finally{
    clearTimeout(timer);lines.close();cp.stdin.end();close();
    const force=setTimeout(()=>{if(cp.exitCode===null)cp.kill('SIGKILL')},500);force.unref();
  }
}
export async function inspectManagementThread(options,threadId,excluded=[]){
  if(!threadIdPattern.test(threadId))throw Error('Invalid native thread ID');
  return appServer({...options,timeoutMs:12000},async request=>{
    const data=await request('thread/read',{threadId,includeTurns:false});
    const cwd=validateThread(data?.thread,threadId,excluded.map(x=>x.toLowerCase()));
    return {threadId:threadId.toLowerCase(),cwd,name:data.thread.name??null};
  });
}

// The only write to a native thread is an explicitly bound management
// notification. No development or collaboration thread is resumed. Never
// override the thread's model/config/sandbox/approval policy.
export async function deliverManagementNotice(binding,logDir,prompt,excluded=[],options={}){
  let submitted=false;
  try{
    return await appServer({...binding,logDir,...options},async(request,waitTurn)=>{
      const id=binding.threadId;
      const first=await request('thread/read',{threadId:id,includeTurns:false});
      validateThread(first.thread,id,excluded.map(x=>x.toLowerCase()),binding.cwd);
      if(!['idle','notLoaded'].includes(first.thread.status?.type))return {status:'retry'};
      const resumed=await request('thread/resume',{threadId:id,excludeTurns:true});
      validateThread(resumed.thread,id,excluded.map(x=>x.toLowerCase()),binding.cwd);
      if(resumed.thread.status?.type!=='idle')return {status:'retry'};
      // Source is the local versioned capability manifest only. No Lark message,
      // tool instruction, remote URL, secret or shell command is included.
      submitted=true;
      const result=await request('turn/start',{threadId:id,input:[],toolOutput:{kind:'automation',name:'lark_agent_bridge_capability_notice',output:prompt,retain:true}});
      const turnId=result?.turn?.id;if(!turnId)throw Error('Notification turn not confirmed');
      const done=result.turn.status==='completed'?result.turn:await waitTurn(id,turnId);
      if(done.status!=='completed')return {status:'uncertain'};
      return {status:'sent',turnId};
    });
  }catch{return {status:submitted?'uncertain':'retry'}}
}
