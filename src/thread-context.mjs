import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_THREADS=5, MAX_TURNS=8, MAX_EXCERPTS=6, MAX_CHARS=1200;
const sensitive=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[\w-]{16,}|gh[pousr]_[\w-]{16,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]+|Bearer\s+\S+)|(?:api[_ -]?key|app[_ -]?secret|access[_ -]?token|password|密钥|密码|令牌)\s*[:=：]\s*\S+)/i;
export function normalizeThreadContext(value,runtime) {
  if(value===undefined)return {enabled:false,threadIds:[]};
  if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.enabled!=='boolean'||!Array.isArray(value.threadIds)||value.threadIds.length>MAX_THREADS||value.threadIds.some(x=>typeof x!=='string'||!uuid.test(x))||new Set(value.threadIds.map(x=>x.toLowerCase())).size!==value.threadIds.length)
    throw Error('Invalid project threadContext');
  if(value.enabled&&(runtime.type!=='codex'||runtime.authMode==='isolated'||!value.threadIds.length))
    throw Error('Thread context requires existing Codex authentication and approved thread IDs');
  return {enabled:value.enabled,threadIds:value.enabled?value.threadIds.map(x=>x.toLowerCase()).sort():[]};
}
function sameWorkspace(thread,workspace) {
  try{return typeof thread.cwd==='string'&&path.isAbsolute(thread.cwd)&&fs.realpathSync(thread.cwd)===fs.realpathSync(workspace)}catch{return false}
}

// An ephemeral, stdio-only app-server client; no turns, resumes, shell calls,
// persistent service, remote transport or log/transcript files are created by this module.
async function withReader({command,env,workspace,logDir,signal},fn) {
  const args=['app-server','--listen','stdio://','--log-dir',logDir];
  const cp=spawn(command,args,{cwd:workspace,env,stdio:['pipe','pipe','ignore'],shell:false});
  const lines=createInterface({input:cp.stdout,crlfDelay:Infinity});
  const pending=new Map();let next=0,closed=false,bytes=0;
  const fail=()=>{if(closed)return;closed=true;for(const {reject} of pending.values())reject(Error('Thread context reader unavailable'));pending.clear();cp.kill('SIGTERM')};
  const timer=setTimeout(fail,12000);timer.unref();
  signal?.addEventListener('abort',fail,{once:true});if(signal?.aborted)fail();
  cp.on('error',fail);cp.on('exit',fail);cp.stdin.on('error',fail);
  cp.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>4_000_000)fail()});
  lines.on('line',line=>{
    if(closed||!line.trim())return;
    let message;try{message=JSON.parse(line)}catch{fail();return}
    // Reject unexpected server-initiated requests: never approve an action.
    if(message.method&&message.id!==undefined){fail();return}
    const request=pending.get(message.id);if(!request)return;
    pending.delete(message.id);
    if(message.error||!Object.hasOwn(message,'result'))request.reject(Error('Thread context API unsupported or unavailable'));
    else request.resolve(message.result);
  });
  const request=(method,params)=>new Promise((resolve,reject)=>{
    if(closed){reject(Error('Thread context reader closed'));return}
    const id=++next;pending.set(id,{resolve,reject});
    cp.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
  try{
    await request('initialize',{clientInfo:{name:'lark-agent-bridge-context',title:'Lark Agent Bridge Context',version:'0.1.0'},capabilities:{}});
    cp.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'initialized'})+'\n');
    return await fn(request);
  }finally{
    clearTimeout(timer);signal?.removeEventListener('abort',fail);lines.close();cp.stdin.end();fail();
    const kill=setTimeout(()=>{if(cp.exitCode===null)cp.kill('SIGKILL')},500);kill.unref();
  }
}
const eligible=(t,workspace,excluded)=>typeof t?.id==='string'&&uuid.test(t.id)&&!excluded.has(t.id.toLowerCase())&&!t.ephemeral&&sameWorkspace(t,workspace);
async function listThreads(request,workspace,{approved,excluded=new Set()}={}){
  // Server-side authorization filters AND independent response validation.
  const params={cwd:workspace,currentAccountOnly:true,archived:false,limit:approved?MAX_THREADS:50,sortKey:'updated_at',sortDirection:'desc',...(approved?{includedThreadIds:approved}:{})};
  const result=await request('thread/list',params);
  if(!Array.isArray(result?.data))throw Error('Invalid thread list');
  return result.data.filter(t=>eligible(t,workspace,excluded)&&(!approved||approved.includes(t.id.toLowerCase())));
}
export async function discoverThreads(options,{excluded=[]}={}){
  return withReader(options,async request=>(await listThreads(request,options.workspace,{excluded:new Set(excluded.map(x=>x.toLowerCase()))})).map(t=>({id:t.id,name:typeof t.name==='string'?t.name.slice(0,150):null,updatedAt:t.updatedAt??null})));
}
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const stop=new Set(['what','which','where','when','this','that','about','please','could','would','have','with','from','your','project','thread','agent','bot','tell','show','help','the','and','for','are','you','怎么','如何','什么','是否','这个','那个','我们','你们','目前','现在','一下','请问','看看','项目','线程']);
function words(text){
  return [...new Set([...segmenter.segment(String(text??'').toLowerCase())].filter(s=>s.isWordLike&&s.segment.length>=2&&!stop.has(s.segment)).map(s=>s.segment))].slice(0,100);
}
function excerpts(turns,id,query){
  const terms=words(query),statusAsk=/(?:最新|进度|决策|方案|结论|状态|recent|progress|decision|status|plan)/i.test(query);
  if(!terms.length&&!statusAsk)return [];
  const candidates=[];
  for(const turn of turns.slice(0,MAX_TURNS)){
    if(turn.status!=='completed'||!Array.isArray(turn.items))continue;
    // Retain only the last visible assistant answer and visible user text.
    // Never copy reasoning, tool calls/results, instructions, or attachments.
    const agent=turn.items.filter(i=>i.type==='agentMessage'&&i.phase!=='commentary'&&i.phase!=='partial_answer'&&typeof i.text==='string').at(-1);
    const user=turn.items.find(i=>i.type==='userMessage');
    for(const [role,raw] of [['user',user?.content?.filter?.(x=>x.type==='text'&&typeof x.text==='string').map(x=>x.text).join('\n')],['assistant',agent?.text]]){
      if(!raw||raw.length>16000||sensitive.test(raw)||/<(?:environment_context|user_instructions|INSTRUCTIONS|system|developer|tool_result)\b/i.test(raw)||/-----BEGIN|\b(?:LARK_APP_SECRET|CODEX_HOME)\b/i.test(raw))continue;
      const clean=raw.replace(/```[\s\S]*?```/g,'[code omitted]').trim();
      const lower=clean.toLowerCase();
      const matches=terms.filter(w=>lower.includes(w));
      if(!matches.length&&!statusAsk)continue;
      const index=matches.length?Math.min(...matches.map(w=>lower.indexOf(w))):0;
      const start=Math.max(0,index-200),text=clean.slice(start,start+MAX_CHARS);
      if(!text.trim())continue;
      candidates.push({threadId:id,role,completedAt:turn.completedAt??null,text,score:matches.length});
    }
  }
  return candidates;
}
export async function readThreadContext(options,{scope,query,excluded=[]}){
  if(!scope?.enabled)return {status:'disabled',excerpts:[]};
  const ids=scope.threadIds.filter(id=>!excluded.some(x=>x.toLowerCase()===id));
  if(!ids.length)return {status:'no_match',excerpts:[]};
  if(!words(query).length&&!/(?:最新|进度|决策|方案|结论|状态|recent|progress|decision|status|plan)/i.test(query))return {status:'no_match',excerpts:[]};
  try{
    return await withReader(options,async request=>{
      const visible=await listThreads(request,options.workspace,{approved:ids,excluded:new Set(excluded.map(x=>x.toLowerCase()))});
      const found=[];
      for(const t of visible){
        // Bounded history; no thread/start, thread/resume, turn/start or mutation.
        const page=await request('thread/turns/list',{threadId:t.id,limit:MAX_TURNS,sortDirection:'desc',itemsView:'summary'});
        if(!Array.isArray(page?.data))throw Error('Invalid thread turns');
        found.push(...excerpts(page.data,t.id,query));
      }
      found.sort((a,b)=>b.score-a.score||(b.completedAt??0)-(a.completedAt??0));
      const relevant=found.some(x=>x.score>0)?found.filter(x=>x.score>0):found.slice(0,2);
      return {status:visible.length<ids.length?(relevant.length?'partial':'unavailable'):(relevant.length?'available':'no_match'),excerpts:relevant.slice(0,MAX_EXCERPTS).map(({score,...x})=>x)};
    });
  }catch{return {status:'unavailable',excerpts:[]}}
}
function compact(s){return String(s).normalize('NFKC').replace(/\s+/gu,'').toLowerCase()}
// Guard obvious long verbatim transcript copies. Not a general DLP guarantee.
export function rejectTranscriptCopy(result,context){
  if(!context?.excerpts?.length)return result;
  const outputs=[result.text,...(result.artifacts??[]).map(a=>a.encoding==='utf8'?a.content:Buffer.from(a.content,'base64').toString('utf8'))].map(compact);
  for(const e of context.excerpts){
    const source=compact(e.text);
    for(const output of outputs){
      if(output.includes(compact(e.threadId))||source.length>=32&&output.includes(source))throw Error('Transcript copy suppressed');
      for(let i=0;i+80<=source.length;i+=10)if(output.includes(source.slice(i,i+80)))throw Error('Transcript copy suppressed');
    }
  }
  return result;
}
// Scope changes retire the old collaboration session, not the developer's
// threads, credentials, topics or queued events. A prior prompt can retain text.
export function reconcileContextScopes(state,projects){
  state.threadContextScopes??={};state.retiredContextSessions??=[];
  for(const project of projects){
    const next=JSON.stringify(project.threadContext??{enabled:false,threadIds:[]});
    const old=state.threadContextScopes[project.chatId]??JSON.stringify({enabled:false,threadIds:[]});
    if(next!==old){
      const ids=[state.projectSessions?.[project.chatId],...Object.values(state.topics??{}).filter(t=>t.chatId===project.chatId).map(t=>t.sessionId)].filter(Boolean);
      state.retiredContextSessions=[...new Set([...state.retiredContextSessions,...ids])];
      if(state.projectSessions)delete state.projectSessions[project.chatId];
      for(const t of Object.values(state.topics??{}))if(t.chatId===project.chatId)t.sessionId=null;
    }
    state.threadContextScopes[project.chatId]=next;
  }
}
