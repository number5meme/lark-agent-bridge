import fs from 'node:fs';
import path from 'node:path';
import {confinedPath} from './project-path.mjs';

export const MAX_ATTACHMENT_BYTES=20*1024*1024;
const MAX_TOTAL_BYTES=40*1024*1024,MAX_FILES=5;
const messageId=/^om_[A-Za-z0-9_-]{3,128}$/;
const resourceKey=/^(?:file|img)_[A-Za-z0-9_-]{3,200}$/;
const textExt=new Set(['.txt','.md','.csv','.tsv','.json','.yaml','.yml']);
const officeExt=new Set(['.docx','.xlsx','.pptx']);
const imageExt=new Set(['.png','.jpg','.jpeg','.webp','.gif']);
const extensionAllowed=ext=>textExt.has(ext)||officeExt.has(ext)||imageExt.has(ext)||ext==='.pdf';
function validName(name){
  if(typeof name!=='string')return null;
  const n=name.normalize('NFC').trim();
  if(!n||n.length>160||/[\\/\x00-\x1f\x7f<>:"|?*]/u.test(n)||n.includes('..')||n.startsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n))return null;
  return n;
}
// Resource descriptors originate in structured SDK events or the verified
// topic history API. Never parse message text as a resource key or URL.
export function normalizeResources(resources){
  if(!Array.isArray(resources))return [];
  const out=[],seen=new Set();
  for(const r of resources.slice(0,30)){
    if(!r||!['file','image'].includes(r.type)||typeof r.fileKey!=='string'||!resourceKey.test(r.fileKey)||seen.has(r.fileKey))continue;
    const fileName=validName(r.fileName);
    // Invalid filenames are rejected, rather than converted into paths.
    if(r.type==='file'&&(!fileName||!extensionAllowed(path.extname(fileName).toLowerCase())))continue;
    seen.add(r.fileKey);out.push({type:r.type,fileKey:r.fileKey,fileName});
  }
  return out;
}
export function resourcesFromHistory(type,body){
  if(!body||typeof body!=='object')return [];
  if(type==='file')return normalizeResources([{type:'file',fileKey:body.file_key,fileName:body.file_name}]);
  if(type==='image')return normalizeResources([{type:'image',fileKey:body.image_key}]);
  if(type!=='post')return [];
  const found=[];let visited=0;
  const walk=(node,depth)=>{
    if(!node||typeof node!=='object'||depth>8||visited++>2000||found.length>=30)return;
    if(!Array.isArray(node)){
      if(node.tag==='img'&&node.image_key)found.push({type:'image',fileKey:node.image_key});
      if(node.tag==='file'&&node.file_key)found.push({type:'file',fileKey:node.file_key,fileName:node.file_name});
    }
    for(const v of Object.values(node))if(typeof v==='object')walk(v,depth+1);
  };
  walk(body,0);return normalizeResources(found);
}
const resourceRequest=/(?:附件|文件|文档|表格|截图|图片|上面的|上边的|PDF|Word|Excel|PPT|\b(?:attachments?|files?|documents?|screenshots?|images?|spreadsheet|docx|xlsx|csv|pdf)\b)/i;
const pluralRequest=/(?:所有|全部|这些|两个|三份|多份|all attachments|all files|both files|these files)/i;
function sameTopic(m,trigger,threadId){
  if(!m||!messageId.test(m.messageId??'')||m.chatId&&m.chatId!==trigger.chatId)return false;
  if(m===trigger||m.messageId===trigger.messageId)return true;
  if(threadId)return m.threadId===threadId||!m.threadId&&(m.messageId===trigger.rootId||Boolean(trigger.rootId&&m.rootId===trigger.rootId));
  return Boolean(trigger.rootId&&m.rootId===trigger.rootId);
}
export function selectTopicResources({message,history=[],origin,threadId}){
  const trigger=message,rows=[...history].filter(m=>sameTopic(m,trigger,threadId)),items=[];
  const add=(m,kind)=>{
    if(!sameTopic(m,trigger,threadId))return;
    for(const r of normalizeResources(m.resources))items.push({...r,messageId:m.messageId,kind});
  };
  add(trigger,'current');if(origin&&origin.messageId!==trigger.messageId)add(origin,'origin');
  const reply=rows.find(m=>m.messageId===trigger.replyToMessageId);
  if(reply)add(reply,'reply');
  const query=[trigger.content,origin?.content].filter(Boolean).join(' ').normalize('NFC').toLowerCase();
  const candidates=rows.flatMap(m=>normalizeResources(m.resources).map(r=>({...r,messageId:m.messageId,kind:'history'})));
  // Explicit filename (or reply) beats recency. A general file question may
  // inspect the latest attachment(s) in this topic only, never a group listing.
  const named=candidates.filter(r=>r.fileName&&query.includes(r.fileName.toLowerCase()));
  if(named.length)items.push(...named);
  else if(!items.length&&resourceRequest.test(query))items.push(...candidates.slice(-(pluralRequest.test(query)?MAX_FILES:1)).reverse());
  const seen=new Set();
  return items.filter(r=>{const k=r.messageId+':'+r.fileKey;if(seen.has(k))return false;seen.add(k);return true}).slice(0,MAX_FILES);
}
function imageExtension(bytes){
  const h=bytes.subarray(0,12);
  if(h.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return '.png';
  if(h.subarray(0,3).toString('hex')==='ffd8ff')return '.jpg';
  if(h.subarray(0,4).toString()==='RIFF'&&h.subarray(8,12).toString()==='WEBP')return '.webp';
  if(['GIF87a','GIF89a'].includes(h.subarray(0,6).toString()))return '.gif';
  return null;
}
function checkedFileName(resource,bytes){
  const img=imageExtension(bytes);
  if(resource.type==='image')return img?'image'+img:null;
  const name=validName(resource.fileName);if(!name)return null;
  const ext=path.extname(name).toLowerCase();
  if(imageExt.has(ext))return img&&(img===ext||img==='.jpg'&&ext==='.jpeg')?name:null;
  if(ext==='.pdf')return bytes.subarray(0,5).toString()==='%PDF-'?name:null;
  if(officeExt.has(ext))return bytes.subarray(0,4).toString('hex')==='504b0304'?name:null;
  if(textExt.has(ext)){
    try{const s=new TextDecoder('utf-8',{fatal:true}).decode(bytes);return s.includes('\0')?null:name}catch{return null}
  }
  return null;
}
async function limitedBytes(source,max,signal){
  if(!source||!source.stream||typeof source.stream[Symbol.asyncIterator]!=='function')throw Error('Invalid attachment stream');
  const stream=source.stream;
  if(Number.isFinite(source.length)&&source.length>max){stream.destroy?.();throw Error('Attachment size limit')}
  const stop=()=>stream.destroy?.(Error('Attachment cancelled'));
  const timer=setTimeout(stop,25000);timer.unref();
  signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();
  try{
    let total=0;const chunks=[];
    for await(const raw of stream){
      if(signal?.aborted)throw Error('Cancelled');
      const chunk=Buffer.from(raw);total+=chunk.length;if(total>max)throw Error('Attachment size limit');chunks.push(chunk);
    }
    if(!total)throw Error('Empty attachment');
    return Buffer.concat(chunks,total);
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);stream.destroy?.()}
}
// Raw IDs stay inside the trusted bridge. The runtime receives only a
// short, readable local pathname and source name for the current task.
export async function prepareTopicAttachments({enabled,stateDir,message,history,origin,threadId,download,signal}){
  const selected=selectTopicResources({message,history,origin,threadId});
  const relevant=selected.length>0||resourceRequest.test(message.content??'');
  if(!enabled)return {status:relevant?'disabled':'not_requested',files:[],failures:[],cleanup(){}};
  if(!selected.length)return {status:relevant?'unavailable':'not_requested',files:[],failures:[],cleanup(){}};
  const chatId=message.chatId;
  if(!/^oc_[A-Za-z0-9_-]{3,128}$/.test(chatId)||!stateDir||typeof download!=='function')return {status:'unavailable',files:[],failures:[],cleanup(){}};
  const group=confinedPath(stateDir,path.join('attachments',chatId));
  fs.mkdirSync(group,{recursive:true,mode:0o700});
  const batch=fs.mkdtempSync(path.join(confinedPath(stateDir,path.join('attachments',chatId)),'turn-'));
  const cleanup=()=>fs.rmSync(batch,{recursive:true,force:true});
  const files=[],failures=[];let remaining=MAX_TOTAL_BYTES;
  try{
    for(const r of selected){
      if(signal?.aborted)throw Error('Cancelled');
      const safeLabel=r.fileName??'image';
      if(remaining<1){failures.push({name:safeLabel,reason:'size_limit'});continue}
      try{
        const source=await download(r.messageId,r.fileKey,r.type,signal);
        const bytes=await limitedBytes(source,Math.min(remaining,MAX_ATTACHMENT_BYTES),signal);
        remaining-=bytes.length;
        const name=checkedFileName(r,bytes);
        if(!name){failures.push({name:safeLabel,reason:'unsupported_format'});continue}
        const target=confinedPath(batch,String(files.length+1).padStart(2,'0')+'-'+name);
        fs.writeFileSync(target,bytes,{flag:'wx',mode:0o400});
        files.push({name,path:target,bytes:bytes.length,type:r.type});
      }catch(e){if(signal?.aborted)throw e;failures.push({name:safeLabel,reason:'download_or_size_failed'})}
    }
    if(!files.length){cleanup();return {status:'unavailable',files,failures,cleanup(){}}}
    return {status:failures.length?'partial':'available',files,failures,cleanup};
  }catch(e){cleanup();throw e}
}
export function messageForPrompt(m){
  if(!m)return m;
  const {resources,...rest}=m;
  if(typeof rest.content==='string')rest.content=rest.content.replace(/<(?:file|folder|video|audio)\s+key="[^"]*"[^>]*\/>/gi,'[attachment]').replace(/!\[image\]\(img_[A-Za-z0-9_-]+\)/gi,'[image attachment]');
  return rest;
}

// If an existing group revokes attachment access, old worker prompts may still
// contain facts from those files. Retire that worker rather than resuming it.
export function reconcileAttachmentScopes(state,projects){
  state.attachmentScopes??={};state.retiredContextSessions??=[];
  for(const p of projects){
    const now=p.topicAttachments===true,was=state.attachmentScopes[p.chatId]===true;
    if(was&&!now){
      const topics=Object.values(state.topics??{}).filter(t=>t.chatId===p.chatId);
      const retired=[state.projectSessions?.[p.chatId],...topics.map(t=>t.sessionId)].filter(Boolean);
      state.retiredContextSessions=[...new Set([...state.retiredContextSessions,...retired])];
      if(state.projectSessions)delete state.projectSessions[p.chatId];
      for(const t of topics)t.sessionId=null;
    }
    state.attachmentScopes[p.chatId]=now;
  }
}

// Called only after acquiring the instance state lock. Clean stale temporary
// downloads from an interrupted prior turn, never other directories/files.
export function cleanupInterruptedAttachments(stateDir){
  const root=confinedPath(stateDir,'attachments');
  if(!fs.existsSync(root))return;
  for(const group of fs.readdirSync(root,{withFileTypes:true})){
    if(!group.isDirectory()||!/^oc_[A-Za-z0-9_-]{3,128}$/.test(group.name))continue;
    const dir=confinedPath(root,group.name);
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(!entry.isDirectory()||!/^turn-[A-Za-z0-9]{6}$/.test(entry.name))continue;
      fs.rmSync(confinedPath(dir,entry.name),{recursive:true,force:true});
    }
  }
}
