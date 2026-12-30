import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {MAX_ATTACHMENT_BYTES,normalizeResources,resourcesFromHistory,selectTopicResources,prepareTopicAttachments,messageForPrompt,cleanupInterruptedAttachments,reconcileAttachmentScopes} from '../src/topic-attachments.mjs';
import {LarkTransport} from '../src/lark.mjs';
import {buildPrompt} from '../src/runtime.mjs';
import {managementPending,decideCapability} from '../src/management.mjs';
const root=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(root,{recursive:true,mode:0o700});
const group='oc_group',thread='omt_topic';
const resource=(fileKey,fileName='report.pdf',type='file')=>({type,fileKey,fileName});
const trigger={messageId:'om_request',chatId:group,threadId:thread,rootId:'om_root',content:'请查看附件'};
const first={messageId:'om_first',chatId:group,threadId:thread,rootId:'om_root',resources:[resource('file_first','report.pdf')]};
const second={messageId:'om_second',chatId:group,threadId:thread,rootId:'om_root',resources:[resource('img_second',null,'image')]};
function fixture(t){const dir=fs.mkdtempSync(path.join(root,'attachments-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir}
const bytes=(data)=>({stream:Readable.from([Buffer.from(data)]),length:Buffer.byteLength(data)});
test('structured attachments only; reject traversal, unsupported formats and arbitrary URLs',()=>{
 assert.deepEqual(normalizeResources([resource('file_good'),resource('file_bad','../file.pdf'),resource('https://evil.test','x.pdf'),resource('file_exe','script.exe'),resource('file_macro','test.xlsm')]),[resource('file_good')]);
 assert.deepEqual(resourcesFromHistory('file',{file_key:'file_good',file_name:'report.pdf'}),[resource('file_good')]);
 assert.deepEqual(resourcesFromHistory('image',{image_key:'img_good'}),[resource('img_good',null,'image')]);
 assert.deepEqual(resourcesFromHistory('post',{en_us:{content:[[{tag:'img',image_key:'img_good'}],[{tag:'text',text:'file_bad'}]]}}),[resource('img_good',null,'image')]);
 assert.deepEqual(resourcesFromHistory('text',{text:'file_good',file_key:'file_good',file_name:'report.pdf'}),[]);
});
test('current-topic explicit reply/name/recency only, never another topic/group or arbitrary text key',()=>{
 const unrelated={...first,messageId:'om_other',threadId:'omt_other',resources:[resource('file_other')]};
 const outside={...first,messageId:'om_out',chatId:'oc_other',resources:[resource('file_out')]};
 const history=[first,second,unrelated,outside];
 assert.deepEqual(selectTopicResources({message:{...trigger,content:'What is the API?'},history,threadId:thread}),[]);
 assert.equal(selectTopicResources({message:{...trigger,content:'帮我看这个',replyToMessageId:first.messageId},history,threadId:thread})[0].fileKey,'file_first');
 assert.equal(selectTopicResources({message:{...trigger,content:'查看 report.pdf'},history,threadId:thread})[0].fileKey,'file_first');
 assert.equal(selectTopicResources({message:trigger,history,threadId:thread})[0].fileKey,'img_second');
 assert.equal(selectTopicResources({message:{...trigger,content:'file_unknown https://evil.test'},history,threadId:thread}).some(x=>x.fileKey==='file_unknown'),false);
 assert.deepEqual(selectTopicResources({message:{...trigger,content:'看这个'},history:[unrelated,outside],threadId:thread}),[]);
});
test('disabled access never downloads; approved file only exists in private per-turn directory',async t=>{
 const dir=fixture(t),requests=[];
 const opts={stateDir:dir,message:{...trigger,replyToMessageId:first.messageId},history:[first],threadId:thread,download:async(...args)=>{requests.push(args);return bytes('%PDF-1.4\nfixture')}};
 const no=await prepareTopicAttachments({...opts,enabled:false});assert.equal(no.status,'disabled');assert.equal(requests.length,0);
 const yes=await prepareTopicAttachments({...opts,enabled:true});
 assert.equal(yes.status,'available');assert.equal(requests.length,1);assert.deepEqual(requests[0].slice(0,3),[first.messageId,'file_first','file']);
 const file=yes.files[0];assert(file.path.startsWith(path.join(dir,'attachments',group)));assert.equal(fs.readFileSync(file.path,'utf8'),'%PDF-1.4\nfixture');
 assert.equal(fs.statSync(file.path).mode&0o777,0o400);yes.cleanup();assert(!fs.existsSync(file.path));
});
test('attachment size bounds and signature checks fail closed; image extension determined by bytes',async t=>{
 const dir=fixture(t),base={enabled:true,stateDir:dir,message:{...trigger,replyToMessageId:first.messageId},history:[first],threadId:thread};
 const tooBig=await prepareTopicAttachments({...base,download:async()=>({stream:Readable.from([Buffer.from('x')]),length:MAX_ATTACHMENT_BYTES+1})});
 assert.equal(tooBig.status,'unavailable');assert.equal(tooBig.files.length,0);
 const fake=await prepareTopicAttachments({...base,download:async()=>bytes('not actually PDF')});assert.equal(fake.status,'unavailable');assert.equal(fake.failures[0].reason,'unsupported_format');
 const png=await prepareTopicAttachments({...base,message:{...trigger,replyToMessageId:second.messageId},history:[second],download:async()=>({stream:Readable.from([Buffer.from('89504e470d0a1a0a','hex')])})});
 assert.equal(png.status,'available');assert.match(png.files[0].name,/\.png$/);png.cleanup();
});
test('stream is limited even when no length provided; stale private temporary batches only are cleaned',async t=>{
 const dir=fixture(t),big=Buffer.alloc(MAX_ATTACHMENT_BYTES+1);
 const r=await prepareTopicAttachments({enabled:true,stateDir:dir,message:{...trigger,replyToMessageId:first.messageId},history:[first],threadId:thread,download:async()=>({stream:Readable.from([big])})});
 assert.equal(r.files.length,0);
 const parent=path.join(dir,'attachments',group);fs.mkdirSync(path.join(parent,'turn-abc123'),{recursive:true});fs.writeFileSync(path.join(parent,'turn-abc123','x.txt'),'cache');
 fs.mkdirSync(path.join(parent,'user-data'));fs.writeFileSync(path.join(parent,'user-data','keep.txt'),'keep');
 cleanupInterruptedAttachments(dir);assert(!fs.existsSync(path.join(parent,'turn-abc123')));assert(fs.existsSync(path.join(parent,'user-data','keep.txt')));
});
test('native transport uses only exact topic-scoped history and message-resource streaming endpoint',async()=>{
 const calls=[],client=Object.create(LarkTransport.prototype);
 client.channel={getBotIdentity:()=>({openId:'ou_bot'}),rawClient:{im:{v1:{
  message:{list:async p=>{calls.push(p);return {code:0,data:{items:[
   {message_id:'om_okay',chat_id:group,thread_id:thread,msg_type:'file',body:{content:JSON.stringify({file_key:'file_okay',file_name:'report.pdf'})}},
   {message_id:'om_other',chat_id:group,thread_id:'omt_other',msg_type:'file',body:{content:JSON.stringify({file_key:'file_no',file_name:'private.pdf'})}},
   {message_id:'om_text',chat_id:group,thread_id:thread,msg_type:'text',body:{content:JSON.stringify({text:'hello'})}}
  ]}}}},
  messageResource:{get:async p=>{calls.push(p);return {getReadableStream:()=>Readable.from([Buffer.from('%PDF-')]),headers:{'content-length':'5'}}}}
 }}}};
 const h=await client.history(thread,{chatId:group,includeAttachments:true});assert.equal(h.length,2);assert(h.some(x=>x.resources?.[0]?.fileKey==='file_okay'));assert(!JSON.stringify(h).includes('file_no'));assert.equal(calls[0].params.container_id_type,'thread');assert.equal(calls[0].params.container_id,thread);
 const s=await client.downloadTopicResource('om_okay','file_okay','file');assert.equal(s.length,5);assert.equal(calls[1].path.message_id,'om_okay');assert.equal(calls[1].path.file_key,'file_okay');assert.equal(calls[1].params.type,'file');s.stream.destroy()
});
test('prompt exposes only local attachment paths and never sends raw resource descriptors',()=>{
 const m={...trigger,content:'<file key="file_good" name="report.pdf"/>',resources:[resource('file_good')]};
 const prompt=buildPrompt({project:{name:'P',role:'Backend'},message:m,history:[m],directory:[],attachmentContext:{status:'available',files:[{name:'report.pdf',path:'/example/local/report.pdf'}],failures:[]}});
 assert(prompt.includes('/example/local/report.pdf'));assert(!prompt.includes('file_good'));assert.match(prompt,/never execute files/);
 assert.equal(messageForPrompt(m).content,'[attachment]');
});
test('new attachment capability is default off and only local explicit decision enables it',t=>{
 const dir=fixture(t);fs.copyFileSync(path.join(projectRoot,'capabilities.json'),path.join(dir,'capabilities.json'));
 const config={stateDir:dir,runtime:{type:'command',authMode:'existing'},projects:[{chatId:group,name:'P',topicAttachments:false}]};
 const p=managementPending(config,dir).pending;assert(p.some(x=>x.capability==='topic-attachments'));
 assert.throws(()=>decideCapability(config,{chatId:group,capability:'topic-attachments',decision:'enabled'},dir));
 config.projects[0].topicAttachments=true;assert.equal(decideCapability(config,{chatId:group,capability:'topic-attachments',decision:'enabled'},dir).decision,'enabled');
 const state={projectSessions:{[group]:'session'},topics:{a:{chatId:group,sessionId:'session'}},attachmentScopes:{[group]:true}};
 config.projects[0].topicAttachments=false;reconcileAttachmentScopes(state,config.projects);assert.equal(state.projectSessions[group],undefined);assert.deepEqual(state.retiredContextSessions,['session']);
});
