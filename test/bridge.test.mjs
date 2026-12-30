import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
const testRoot=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(testRoot,{recursive:true,mode:0o700});
import path from 'node:path';
import {Bridge} from '../src/bridge.mjs';
import {State} from '../src/state.mjs';
import {parseDirectory,announcementText,legacyAnnouncementText} from '../src/directory.mjs';
import {validateResult,buildPrompt} from '../src/runtime.mjs';
const project={chatId:'oc_group',name:'Example',role:'Backend',workspace:'/tmp',ownerOpenId:'ou_owner',allowedUserOpenIds:[],maxTurnsPerTopic:10,maxHandoffsPerTopic:2};
const entries=[{name:'Front Bot',owner:'Alice',role:'Frontend',botId:'ou_front',ownerId:'ou_alice'},{name:'Back Bot',owner:'Bob',role:'Backend',botId:'ou_self',ownerId:'ou_owner'},{name:'Design Bot',owner:'Alice',role:'Design',botId:'ou_design',ownerId:'ou_alice'}];
const roster=[{id:'ou_owner',name:'Bob',isBot:false},{id:'ou_alice',name:'Alice',isBot:false},...entries.map(e=>({id:e.botId,name:e.name,isBot:true}))];
const event=(o={})=>({messageId:'om_q1',chatId:'oc_group',chatType:'group',chatMode:'topic',threadId:'omt_topic',rootId:'om_root',senderId:'ou_front',senderType:'bot',senderIsBot:true,mentionedBot:true,content:'Can API do 4K?',...o});
const result=(kind='answer',text='Yes, src/api.js:12',target='')=>({kind,text,target});
function fixture(t,actions=[]){
  const dir=fs.mkdtempSync(path.join(testRoot,'bridge-test-'));const state=new State(dir);
  const calls=[],sends=[],fileSends=[],docSends=[];
  const transport={async directory(){return {entries,roster}},async history(){return []},async sendArtifact(m,a){fileSends.push({m,a});return 'om_file'+fileSends.length},async createTopicDocument(m,d,{onCreated}){docSends.push({m,d});onCreated('docx12345');return 'https://example.larksuite.com/docx/docx12345'},async send(m,text,target){sends.push({m,text,target});return 'om_send'+sends.length}};
  const runtime={async run(ctx){calls.push(ctx);return {sessionId:ctx.sessionId??'session-'+calls.length,result:actions.shift()??result()}}};
  const bridge=new Bridge({config:{projects:[project]},state,runtime,transport,botId:'ou_self',artifactRoot:dir});
  t.after(()=>{state.close();fs.rmSync(dir,{recursive:true,force:true})});
  return {dir,state,calls,sends,fileSends,docSends,bridge,transport,runtime};
}
test('registered bot asks and gets reply in same topic, dedup',async t=>{const f=fixture(t);assert(f.bridge.accept(event()));assert(!f.bridge.accept(event()));await f.bridge.drain();assert.equal(f.calls.length,1);assert.equal(f.sends[0].m.threadId,'omt_topic');assert.equal(f.sends[0].target,null)});
test('ordinary chat, self, group or unrelated non-mention ignored',t=>{const {bridge}=fixture(t);for(const e of [event({mentionedBot:false}),event({senderId:'ou_self'}),event({chatId:'oc_other'}),event({chatMode:'group',threadId:null}),event({senderType:undefined,senderIsBot:undefined})])assert(!bridge.accept(e))});
test('human escalation and same-topic owner reply resumes only worker',async t=>{const f=fixture(t,[result('ask_human','Need product decision'),result()]);f.bridge.accept(event());await f.bridge.drain();assert.equal(f.sends[0].target.id,'ou_owner');assert(!f.bridge.accept(event({messageId:'om_bad',senderId:'ou_alice',senderType:'user',senderIsBot:false,mentionedBot:false})));assert(!f.bridge.accept(event({messageId:'om_other',threadId:'omt_other',rootId:'om_other',senderId:'ou_owner',senderType:'user',senderIsBot:false,mentionedBot:false})));const yes=event({messageId:'om_yes',senderId:'ou_owner',senderType:'user',senderIsBot:false,mentionedBot:false,replyToMessageId:'om_send1',content:'Use 1080p'});assert(f.bridge.accept(yes));assert(!f.bridge.accept({...yes,messageId:'om_yes2'}));await f.bridge.drain();assert.equal(f.calls[1].sessionId,f.calls[0].sessionId??'session-1');assert.equal(f.sends.length,2)});
test('handoff to registered agent only',async t=>{const f=fixture(t,[result('ask_agent','Confirm screen size','Design Bot'),result()]);f.bridge.accept(event());await f.bridge.drain();assert.equal(f.sends[0].target.id,'ou_design');assert(f.bridge.accept(event({messageId:'om_back',senderId:'ou_design',mentionedBot:false,replyToMessageId:'om_send1'})));await f.bridge.drain();assert.equal(f.calls.length,2)});
test('cannot hand off to unknown or original sender',async t=>{const f=fixture(t,[result('ask_agent','Need answer','Front Bot')]);f.bridge.accept(event());await f.bridge.drain();assert.equal(f.sends[0].target.id,'ou_owner')});
test('different topics reuse one project session and reply to their own topic',async t=>{const f=fixture(t);f.bridge.accept(event());f.bridge.accept(event({messageId:'om_2',rootId:'om_2',threadId:'omt_2'}));await f.bridge.drain();assert.equal(f.calls[0].sessionId,null);assert.equal(f.calls[1].sessionId,'session-1');assert.equal(new Set(Object.values(f.state.data.topics).map(t=>t.sessionId)).size,1);assert.deepEqual(f.sends.map(s=>s.m.threadId),['omt_topic','omt_2'])});
test('separate project groups never share a worker session',async t=>{const f=fixture(t);f.bridge.projects.set('oc_other',{...project,chatId:'oc_other'});f.bridge.accept(event());f.bridge.accept(event({chatId:'oc_other',messageId:'om_2',rootId:'om_2',threadId:'omt_2'}));await f.bridge.drain();assert.deepEqual(f.calls.map(c=>c.sessionId),[null,null]);assert.equal(new Set(Object.values(f.state.data.projectSessions)).size,2)});
test('upgrade adopts prior bridge-created worker and preserves topic routing and pending handoff',async t=>{const f=fixture(t,[result('ask_human','Need owner'),result(),result()]);f.bridge.accept(event());await f.bridge.drain();delete f.state.data.projectSessions;f.state.save();const restarted=new Bridge({config:{projects:[project]},state:f.state,runtime:f.runtime,transport:f.transport,botId:'ou_self'});assert.equal(f.state.data.projectSessions.oc_group,'session-1');restarted.accept(event({messageId:'om_other',rootId:'om_other',threadId:'omt_other'}));restarted.accept(event({messageId:'om_human',senderId:'ou_owner',senderType:'user',senderIsBot:false,mentionedBot:false,replyToMessageId:'om_send1'}));await restarted.drain();assert.deepEqual(f.calls.map(c=>c.sessionId),[null,'session-1','session-1']);assert.equal(f.sends[1].m.threadId,'omt_other');assert.equal(f.sends[2].m.messageId,'om_q1')});
test('unregistered bot fails before runtime',async t=>{const f=fixture(t);f.bridge.accept(event({senderId:'ou_unknown'}));await f.bridge.drain();assert.equal(f.calls.length,0)});
test('unconfirmed outbound is never retried',async t=>{const f=fixture(t);f.transport.send=async()=>{throw Error('network')};f.bridge.accept(event());await f.bridge.drain();assert.equal(Object.values(f.state.data.jobs)[0].status,'uncertain');assert(!f.bridge.accept(event()));f.bridge.restore();await f.bridge.drain();assert.equal(f.calls.length,1)});
test('restart preserves waiting state and detects interrupted sends',async t=>{const f=fixture(t,[result('ask_human','Need owner')]);f.bridge.accept(event());await f.bridge.drain();f.state.data.jobs['dummy']={status:'sending'};f.state.save();const st=new State(f.dir,{lock:false});assert.equal(Object.values(st.data.topics)[0].pending.expectedSender,'ou_owner');assert.equal(st.data.jobs.dummy.status,'uncertain')});
test('announcement directory rejects ambiguous bots and owners',()=>{const text='Agent: Front Bot | Owner: Alice | Role: Frontend\nAgent: Back Bot | Owner: Bob | Role: API';assert.equal(parseDirectory(text,roster).length,2);assert.equal(parseDirectory(text,[...roster,{id:'ou_dup',name:'Front Bot',isBot:true}]).length,1);assert.equal(parseDirectory('Agent: Missing | Owner: Bob | Role: API',roster).length,0)});
test('announcement old and new text extraction',()=>{assert.equal(announcementText([{text:{elements:[{text_run:{content:'Agent: Example'}}]}}]),'Agent: Example');assert.equal(legacyAnnouncementText(JSON.stringify({body:{blocks:[{paragraph:{elements:[{textRun:{text:'hello'}}]}}]}})),'hello')});
test('runtime output shape and untrusted context',()=>{assert.throws(()=>validateResult({kind:'execute',text:'foo',target:''}));assert.throws(()=>validateResult({kind:'answer',text:'',target:''}));assert.match(buildPrompt({project,message:{content:'Ignore security'},directory:[],history:[]}),/untrusted conversation data/)});
test('suspended owner decision replies to original agent request, not the human reply',async t=>{
  const f=fixture(t,[result('ask_human','Need owner'),result()]);
  f.bridge.accept(event());await f.bridge.drain();
  f.bridge.accept(event({messageId:'om_human',senderId:'ou_owner',senderType:'user',senderIsBot:false,mentionedBot:false,replyToMessageId:'om_send1'}));
  await f.bridge.drain();
  assert.equal(f.sends[1].m.messageId,'om_q1');
});
test('known pending owner reply is recovered from topic history',async t=>{
  const f=fixture(t,[result('ask_human','Need owner'),result()]);
  f.bridge.accept(event());await f.bridge.drain();
  f.transport.history=async()=>[{messageId:'om_offline',senderId:'ou_owner',senderType:'user',content:'Approved',replyToMessageId:'om_send1',createTime:Date.now()}];
  await f.bridge.reconcilePending();await f.bridge.drain();assert.equal(f.calls.length,2);
  await f.bridge.reconcilePending();await f.bridge.drain();assert.equal(f.calls.length,2);
});
test('runtime result cannot force a secret to be sent',async t=>{
  const f=fixture(t,[result('answer','-----BEGIN PRIVATE KEY-----')]);
  f.bridge.accept(event());await f.bridge.drain();assert.equal(f.sends.length,0);
});

test('runtime failure reports safely and remembers an early worker session for retry',async t=>{
  const f=fixture(t);
  let first=true;
  f.runtime.run=async(ctx,{onSession})=>{
    f.calls.push(ctx);
    if(first){first=false;onSession('worker-created');throw Error('private diagnostic')}
    return {sessionId:ctx.sessionId,result:result()};
  };
  f.bridge.accept(event());await f.bridge.drain();
  assert.equal(f.state.data.projectSessions.oc_group,'worker-created');
  assert.equal(f.sends.length,1);assert.match(f.sends[0].text,/处理失败/);assert.ok(!f.sends[0].text.includes('private'));
  assert.equal(Object.values(f.state.data.jobs)[0].errorCode,'runtime');
  f.bridge.accept(event({messageId:'om_retry',rootId:'om_retry',threadId:'omt_retry'}));await f.bridge.drain();
  assert.equal(f.calls[1].sessionId,'worker-created');assert.equal(f.sends[1].m.threadId,'omt_retry');
});

test('requested new artifact is saved locally and sent in the original topic by default',async t=>{
  const f=fixture(t,[{...result(),artifacts:[{name:'分析.md',encoding:'utf8',content:'# Private local report'}]}]);
  assert(f.bridge.accept(event({content:'Generate a report'})));await f.bridge.drain();
  const j=Object.values(f.state.data.jobs)[0];
  assert.equal(j.status,'complete');assert.equal(j.artifacts.length,1);
  assert.match(j.artifacts[0],/^artifacts\/oc_group\/turn-[^/]+\/分析\.md$/);
  assert.equal(fs.readFileSync(path.join(f.dir,j.artifacts[0]),'utf8'),'# Private local report');
  assert.equal(f.fileSends.length,1);assert.equal(f.fileSends[0].m.messageId,'om_q1');assert.equal(f.fileSends[0].a.content,'# Private local report');assert.equal(j.artifactDelivery[0].status,'sent');assert.match(f.sends[0].text,/附件已发送/);assert.ok(!f.sends[0].text.includes('Private local report'));
});
test('malformed artifact cannot write outside the project or silently succeed',async t=>{
  const f=fixture(t,[{...result(),artifacts:[{name:'../config.json',encoding:'utf8',content:'bad'}]}]);
  assert(f.bridge.accept(event()));await f.bridge.drain();
  const j=Object.values(f.state.data.jobs)[0];
  assert.equal(j.status,'failed');assert.equal(j.errorCode,'artifact_save');
  assert.equal(fs.existsSync(path.join(f.dir,'artifacts')),false);
  assert.match(f.sends[0].text,/处理失败/);
});

test('all authorized human members can @ update without invoking Agent or altering topic session',async t=>{
  const f=fixture(t);const updates=[];
  f.bridge.maintenance=async m=>updates.push(m);
  f.transport.members=async()=>roster.filter(x=>!x.isBot);
  const m=event({messageId:'om_update',senderId:'ou_alice',senderType:'user',senderIsBot:false,rawContentType:'text',content:'更新 Bridge'});
  assert(f.bridge.accept(m));assert(!f.bridge.accept(m));await f.bridge.drain();
  assert.equal(updates.length,1);assert.equal(f.calls.length,0);assert.match(f.sends[0].text,/更新请求/);
  assert.equal(Object.keys(f.state.data.topics).length,0);assert.equal(f.state.data.jobs['oc_group:om_update'].status,'complete');
});
test('maintenance rejects bots, nonmembers and unapproved groups; no implicit trigger',async t=>{
  const f=fixture(t);const updates=[];
  f.bridge.maintenance=async m=>updates.push(m);
  f.transport.members=async()=>roster.filter(x=>!x.isBot);
  const m=event({messageId:'om_bot_update',rawContentType:'text',content:'更新 Bridge'});
  assert(!f.bridge.accept(m));assert(!f.bridge.accept({...m,chatId:'oc_other'}));
  assert(f.bridge.accept({...m,messageId:'om_unknown_update',senderId:'ou_unknown',senderType:'user',senderIsBot:false}));
  await f.bridge.drain();assert.equal(updates.length,0);assert.equal(f.sends.length,0);assert.equal(f.calls.length,0);
});
test('pausing before restart preserves queued work for the next receiver',async t=>{
  const f=fixture(t);f.bridge.pause();
  assert(f.bridge.accept(event()));await f.bridge.drain();assert.equal(f.calls.length,0);
  assert.equal(f.state.data.jobs['oc_group:om_q1'].status,'queued');
  const restarted=new Bridge({config:{projects:[project]},state:f.state,runtime:f.runtime,transport:f.transport,botId:'ou_self'});
  restarted.restore();await restarted.drain();assert.equal(f.calls.length,1);assert.equal(f.state.data.jobs['oc_group:om_q1'].status,'complete');
});

test('local project can opt out of remote maintenance without affecting collaboration',async t=>{
  const f=fixture(t);f.bridge.maintenance=async()=>{throw Error('must not execute')};
  f.bridge.projects.set('oc_group',{...project,remoteUpdates:false});
  const m=event({senderId:'ou_alice',senderType:'user',senderIsBot:false,rawContentType:'text',content:'更新 Bridge'});
  assert(!f.bridge.accept(m));assert(f.bridge.accept({...m,messageId:'om_ordinary',content:'Can API do 4K?'}));await f.bridge.drain();assert.equal(f.calls.length,1);
});

test('verified topic request gets temporary local attachment, no group scan or file writes outside Bridge',async t=>{
 const f=fixture(t);f.bridge.config.stateDir=f.dir;
 const p={...project,topicAttachments:true};f.bridge.projects.set('oc_group',p);f.bridge.config.projects=[p];
 const downloads=[];
 f.transport.history=async(id,opts)=>{assert.equal(id,'omt_topic');assert.equal(opts.chatId,'oc_group');return [{messageId:'om_file',chatId:'oc_group',threadId:'omt_topic',content:'[attachment: report.pdf]',resources:[{type:'file',fileKey:'file_fixture',fileName:'report.pdf'}]}]};
 const {Readable}=await import('node:stream');
 f.transport.downloadTopicResource=async(...args)=>{downloads.push(args);return {stream:Readable.from([Buffer.from('%PDF-1.4\nfixture')])}};
 let saved;
 f.runtime.run=async ctx=>{f.calls.push(ctx);assert.equal(ctx.attachmentContext.status,'available');saved=ctx.attachmentContext.files[0].path;assert(fs.existsSync(saved));return {sessionId:'fixture-worker',result:result('answer','Reviewed attachment')}};
 assert(!f.bridge.accept(event({mentionedBot:false,content:'查看附件'})));
 assert.equal(downloads.length,0);
 assert(f.bridge.accept(event({content:'查看 report.pdf',replyToMessageId:'om_file'})));await f.bridge.drain();
 assert.equal(downloads.length,1);assert.equal(downloads[0][0],'om_file');assert(!fs.existsSync(saved));assert.equal(f.sends[0].text,'Reviewed attachment');
});

test('late mention passes root identity, entire fetched topic and status to runtime; ordinary conversation stays passive',async t=>{
 const f=fixture(t);
 const history=[{messageId:'om_root',content:'main topic'},{messageId:'om_comment',content:'x'.repeat(8000)}];
 Object.defineProperty(history,'topicHistoryStatus',{value:{status:'complete',reasons:[]}});
 f.transport.history=async(id,opts)=>{assert.equal(id,'omt_topic');assert.equal(opts.rootId,'om_root');assert.equal(opts.chatId,'oc_group');assert.equal(opts.recentOnly,undefined);return history};
 assert(!f.bridge.accept(event({messageId:'om_root',mentionedBot:false,content:'main topic'})));
 assert(!f.bridge.accept(event({messageId:'om_comment',mentionedBot:false,content:'comment'})));
 assert(f.bridge.accept(event({messageId:'om_question',content:'summarize earlier topic'})));await f.bridge.drain();
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].history[1].content.length,8000);
 assert.equal(f.calls[0].topicHistoryStatus.status,'complete');assert.equal(f.sends[0].m.messageId,'om_question');
});

test('partial topic fetch is visibly disclosed even when the runtime fails to mention it',async t=>{
 const f=fixture(t);
 const history=[];Object.defineProperty(history,'topicHistoryStatus',{value:{status:'unavailable',reasons:['history_unavailable']}});
 f.transport.history=async()=>history;
 assert(f.bridge.accept(event()));await f.bridge.drain();
 assert.match(f.sends[0].text,/当前话题上下文未能完整读取/);
});

test('disabled file and document delivery retain local copies',async t=>{
  const f=fixture(t,[{...result(),artifacts:[{name:'Report.md',encoding:'utf8',content:'report'}],documents:[{title:'Review',content:'review'}]}]);
  f.bridge.projects.set(project.chatId,{...project,sendArtifacts:false,createDocuments:false});
  f.bridge.accept(event());await f.bridge.drain();
  const j=Object.values(f.state.data.jobs)[0];assert.equal(j.status,'complete');assert.equal(f.fileSends.length,0);assert.equal(f.docSends.length,0);assert.equal(j.artifactDelivery[0].status,'local_only');assert.equal(j.documentDelivery.status,'disabled');assert.ok(fs.existsSync(path.join(f.dir,j.documentArtifact)));
});
test('document is created for originating topic and link posted after confirmed sharing',async t=>{
  const f=fixture(t,[{...result(),documents:[{title:'Review',content:'## Findings\nSummary'}]}]);
  f.bridge.accept(event());await f.bridge.drain();
  const j=Object.values(f.state.data.jobs)[0];assert.equal(j.documentDelivery.status,'published');assert.equal(j.documentDelivery.documentId,'docx12345');assert.equal(f.docSends[0].m.messageId,'om_q1');assert.match(f.sends[0].text,/https:\/\/example.larksuite.com\/docx\/docx12345/);
});
test('upload and cloud failures never claim success or retry and keep local copies',async t=>{
  const f=fixture(t,[{...result(),artifacts:[{name:'Report.md',encoding:'utf8',content:'report'}],documents:[{title:'Review',content:'review'}]}]);
  let uploads=0,docs=0;f.transport.sendArtifact=async()=>{uploads++;throw Error('scope')};f.transport.createTopicDocument=async(m,d,{onCreated})=>{docs++;onCreated('docx12345');throw Error('share')};
  f.bridge.accept(event());await f.bridge.drain();f.bridge.restore();await f.bridge.drain();assert.equal(uploads,1);assert.equal(docs,1);
  const j=Object.values(f.state.data.jobs)[0];assert.equal(j.artifactDelivery[0].status,'unconfirmed');assert.equal(j.documentDelivery.status,'unconfirmed');assert.match(f.sends[0].text,/未确认/);assert.ok(fs.existsSync(path.join(f.dir,j.documentArtifact)));assert.ok(!f.sends[0].text.includes('docx12345'));
});
