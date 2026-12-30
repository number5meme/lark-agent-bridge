import {validateDocuments} from './documents.mjs';
import {saveArtifacts,validateArtifacts} from './artifacts.mjs';
import {reconcileContextScopes} from './thread-context.mjs';
import {isUpdateCommand} from './self-update.mjs';
import {managementThreadIds,reconcileManagementExclusions} from './management.mjs';
import {normalizeResources,prepareTopicAttachments,reconcileAttachmentScopes} from './topic-attachments.mjs';
const kind=m=>m.senderIsBot===true||['bot','app'].includes(m.senderType)?'bot':m.senderType==='user'?'human':'unknown';
const mini=m=>({messageId:m.messageId,chatId:m.chatId,chatType:m.chatType,chatMode:m.chatMode,threadId:m.threadId,rootId:m.rootId,replyToMessageId:m.replyToMessageId,senderId:m.senderId,senderType:m.senderType,senderIsBot:m.senderIsBot,mentionedBot:m.mentionedBot===true,resources:['file','image','post'].includes(m.rawContentType)?normalizeResources(m.resources):[],content:String(m.content??'').slice(0,128*1024),...(String(m.content??'').length>128*1024?{contentTruncated:true}:{}),createTime:m.createTime??Date.now()});
const sameTopic=(t,m)=>t.chatId===m.chatId&&(t.rootId===(m.rootId??m.messageId)||(m.threadId&&t.threadId===m.threadId)||(t.pending?.questionId&&t.pending.questionId===m.replyToMessageId));
const safeOutput=(text)=>!/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b)/.test(text);
export class Bridge {
  constructor({config,state,runtime,transport,botId,artifactRoot,maintenance}){
    Object.assign(this,{config,state,runtime,transport,botId,artifactRoot,maintenance});
    this.projects=new Map(config.projects.map(p=>[p.chatId,p]));
    // One bridge-owned worker session per configured project group.
    this.state.data.projectSessions??={};
    reconcileContextScopes(this.state.data,config.projects);
    reconcileAttachmentScopes(this.state.data,config.projects);
    if(config.stateDir)reconcileManagementExclusions(this.state.data,config.projects,managementThreadIds(config.stateDir));
    const sessions=this.state.data.projectSessions;
    for(const p of config.projects){
      // Adopt the first already-created worker from the previous per-topic format.
      // Never adopt a primary development session or one supplied in a message.
      if(!sessions[p.chatId]){
        const prior=Object.values(this.state.data.topics).find(t=>t.chatId===p.chatId&&t.sessionId);
        if(prior)sessions[p.chatId]=prior.sessionId;
      }
    }
    if(new Set(Object.values(sessions)).size!==Object.keys(sessions).length)throw Error('Worker session shared across different project groups');
    this.state.save();
    this.tail=Promise.resolve();this.active=null;this.paused=false;
  }
  topicFor(m){return Object.values(this.state.data.topics).find(t=>sameTopic(t,m))}
  accept(raw) {
    const m=mini(raw),p=this.projects.get(m.chatId);
    if(!p||m.chatType!=='group'||!m.messageId||!m.senderId||m.senderId===this.botId||kind(m)==='unknown'||!m.content.trim()&&!m.resources.length)return false;
    if(m.chatMode!=='topic'&&!m.threadId)return false; // group topics required for isolation
    if(kind(m)==='human'&&p.allowedUserOpenIds?.length&&!p.allowedUserOpenIds.includes(m.senderId)&&m.senderId!==p.ownerOpenId)return false;
    const id=m.chatId+':'+m.messageId;if(this.state.data.jobs[id])return false;
    if(isUpdateCommand(raw)){
      // Verified humans in an authorized group may issue the fixed maintenance
      // command. Do not route it through model tools or consume a topic turn.
      if(kind(m)!=='human'||p.remoteUpdates===false||!this.maintenance)return false;
      this.state.data.jobs[id]={id,message:m,maintenance:'update',status:'queued',receivedAt:Date.now()};
      this.state.save();this.enqueue(id);return true;
    }
    let t=this.topicFor(m);
    const pending=t?.pending;
    const continuation=Boolean(pending&&pending.expectedSender===m.senderId&&pending.kind===kind(m)&&((m.replyToMessageId===pending.questionId)||(pending.kind==='human'&&sameTopic(t,m))));
    if(!continuation&&!m.mentionedBot)return false;
    if(t?.pending&&!continuation)return false;
    if(!t){
      const key=m.chatId+':'+(m.rootId??m.threadId??m.messageId);
      t={key,chatId:m.chatId,rootId:m.rootId??m.messageId,threadId:m.threadId??null,sessionId:null,turns:0,handoffs:0,status:'queued',pending:null};
      this.state.data.topics[key]=t;
    }
    if(m.threadId)t.threadId=m.threadId;
    // Atomically reserve a response so several replies cannot resume the same pending decision.
    if(continuation&&pending.claimedBy)return false;
    if(continuation)pending.claimedBy=id;
    this.state.data.jobs[id]={id,topicKey:t.key,message:m,continuation,status:'queued',receivedAt:Date.now()};
    this.state.save(); this.enqueue(id);return true;
  }
  enqueue(id){this.tail=this.tail.then(()=>this.process(id)).catch(()=>console.error('Bridge processing error; inspect local status'))}
  restore(){for(const j of Object.values(this.state.data.jobs))if(j.status==='queued')this.enqueue(j.id)}
  async drain(){await this.tail}
  async processMaintenance(j){
    const m=j.message,p=this.projects.get(m.chatId);
    j.status='running';this.state.save();
    try{
      if(!p||p.remoteUpdates===false||kind(m)!=='human'||m.mentionedBot!==true||p.allowedUserOpenIds?.length&&!p.allowedUserOpenIds.includes(m.senderId)&&m.senderId!==p.ownerOpenId)throw Error('Unapproved maintenance caller');
      const members=await this.transport.members(m.chatId);
      if(!members.some(x=>!x.isBot&&x.id===m.senderId)||!members.some(x=>!x.isBot&&x.id===p.ownerOpenId))throw Error('Unverified maintenance caller');
      j.status='sending';this.state.save();
      j.replyId=await this.transport.send(m,'收到 Bridge 更新请求，正在核对官方仓库并检查新版本。',null);
      await this.maintenance(m);
      j.status='complete';this.state.save();
    }catch{
      const acknowledged=Boolean(j.replyId);
      j.status=j.status==='sending'&&!acknowledged?'uncertain':'failed';j.errorCode='maintenance';this.state.save();
      if(acknowledged)try{await this.transport.send(m,'未能启动 Bridge 更新，请检查本机 Bot 状态。',null)}catch{}
    }
  }
  async process(id){
    const j=this.state.data.jobs[id];if(this.paused||!j||j.status!=='queued')return;
    if(j.maintenance==='update'){await this.processMaintenance(j);return}
    const t=this.state.data.topics[j.topicKey],p=this.projects.get(t.chatId),m=j.message;
    if(!p){j.status='failed';this.state.save();return}
    if(t.pending&&(!j.continuation||t.pending.claimedBy!==id)){j.status='superseded';this.state.save();return}
    if(t.turns>=p.maxTurnsPerTopic){j.status='limit';t.status='limit';this.state.save();return}
    const pending=j.continuation?t.pending:null;
    if(j.continuation)t.pending=null;
    else t.originMessage=m;
    j.status='running';t.status='running';t.turns++;this.state.save();
    this.active=new AbortController();
    let stage='directory',verified=false,attachmentContext;
    try {
      const {entries,roster}=await this.transport.directory(t.chatId);
      stage='sender_verification';
      if(kind(m)==='bot'&&!entries.some(e=>e.botId===m.senderId))throw Error('Unregistered bot');
      if(kind(m)==='human'&&!roster.some(x=>!x.isBot&&x.id===m.senderId))throw Error('Unknown human sender');
      stage='owner_verification';
      const owner=roster.find(x=>!x.isBot&&x.id===p.ownerOpenId);
      if(!owner?.name)throw Error('Configured owner not present in group');
      verified=true;stage='history';
      const history=await this.transport.history(t.threadId,{chatId:t.chatId,rootId:m.rootId??t.rootId,includeAttachments:p.topicAttachments===true,signal:this.active.signal});
      stage='attachment';
      try{
        attachmentContext=await prepareTopicAttachments({enabled:p.topicAttachments===true,stateDir:this.config.stateDir,message:m,history,origin:j.continuation?t.originMessage:null,threadId:t.threadId,download:this.transport.downloadTopicResource?.bind(this.transport),signal:this.active.signal});
      }catch(e){if(this.active.signal.aborted)throw e;attachmentContext={status:'unavailable',files:[],failures:[]}}
      stage='runtime';
      // A local owner may bind/rebind while the receiver is online. Retire the
      // previous context-bearing worker before reading anything in the new scope.
      const managementIds=this.config.stateDir?managementThreadIds(this.config.stateDir):[];
      if(reconcileManagementExclusions(this.state.data,this.config.projects,managementIds))this.state.save();
      // Lark topic state remains independent; only the project's worker session is shared.
      const rememberSession=sessionId=>{
        const existing=this.state.data.projectSessions[t.chatId];
        if(!sessionId||(existing&&sessionId!==existing)||Object.entries(this.state.data.projectSessions).some(([key,id])=>key!==t.chatId&&id===sessionId))throw Error('Unexpected worker session');
        this.state.data.projectSessions[t.chatId]=sessionId;
        t.sessionId=sessionId;
        this.state.save();
      };
      const out=await this.runtime.run({project:p,message:m,history,topicHistoryStatus:history.topicHistoryStatus,attachmentContext:attachmentContext?{status:attachmentContext.status,files:attachmentContext.files,failures:attachmentContext.failures}:undefined,directory:entries.map(({name,owner,role})=>({name,owner,role})),pending:pending?{kind:pending.kind,question:pending.question}:null,sessionId:this.state.data.projectSessions[t.chatId]??null,excludedThreadIds:[...Object.values(this.state.data.projectSessions),...(this.state.data.retiredContextSessions??[]),...managementIds]},{signal:this.active.signal,onSession:rememberSession});
      rememberSession(out.sessionId);
      stage='output_validation';
      let {kind:action,text,target:name}=out.result;
      if(!safeOutput(text))throw Error('Secret-pattern output suppressed');
      if(['partial','unavailable'].includes(history.topicHistoryStatus?.status))text='当前话题上下文未能完整读取，以下基于已获取内容。\n\n'+text;
      let target=null;
      if(action==='ask_agent'){
        const entry=entries.find(e=>e.name===name&&e.botId!==this.botId&&e.botId!==m.senderId);
        if(!entry||t.handoffs>=p.maxHandoffsPerTopic){action='ask_human';text='协作对象无法确认或已达交接上限。\n'+text}
        else {target={id:entry.botId,name:entry.name,isBot:true};t.handoffs++}
      }
      if(action==='ask_human')target={id:owner.id,name:owner.name,isBot:false};
      if(this.active.signal.aborted)throw Error('Cancelled');
      const destination=action==='answer'?(t.originMessage??m):m;
      stage='artifact_save';
      const files=action==='answer'?validateArtifacts(out.result.artifacts??[]):[];
      const docs=action==='answer'?validateDocuments(out.result.documents??[]):[];
      const deliveryNotes=[];
      if(files.length){
        stage='artifact_save';
        j.artifacts=saveArtifacts(t.chatId,files,this.artifactRoot);
        this.state.save();
      }
      // Persist intent before any external side effect, never replay uncertain
      // sends or create a second document on a restarted job.
      stage='send';j.status='sending';j.action=action;t.status='sending';this.state.save();
      if(files.length){
        j.artifactDelivery=[];this.state.save();
        for(const [i,a] of files.entries()){
          const receipt={name:a.name,status:p.sendArtifacts===false?'local_only':'sending'};
          j.artifactDelivery.push(receipt);this.state.save();
          if(p.sendArtifacts!==false){
            try{
              if(this.active.signal.aborted)throw Error('Cancelled');
              receipt.messageId=await this.transport.sendArtifact(destination,a);
              if(!receipt.messageId)throw Error('Unconfirmed');
              receipt.status='sent';
            }catch{receipt.status='unconfirmed'}
            this.state.save();
          }
          deliveryNotes.push(receipt.status==='sent'?'附件已发送：'+a.name:receipt.status==='local_only'?'本机已保存（发送关闭）：'+j.artifacts[i]:'附件发送未确认，本机已保存：'+j.artifacts[i]+'（检查 Lark 上传文件权限）');
        }
      }
      if(docs.length){
        const d=docs[0],receipt={status:p.createDocuments===false?'disabled':'creating'};
        j.documentDelivery=receipt;this.state.save();
        // Always retain a local recovery copy, even if Lark scopes are missing.
        try{
          const copy=saveArtifacts(t.chatId,[{name:'Lark-document.md',encoding:'utf8',content:'# '+d.title+'\n\n'+d.content}],this.artifactRoot);
          j.documentArtifact=copy[0];this.state.save();
          if(p.createDocuments!==false){
            if(this.active.signal.aborted)throw Error('Cancelled');
            receipt.url=await this.transport.createTopicDocument(destination,d,{signal:this.active.signal,onCreated:id=>{receipt.documentId=id;this.state.save()}});
            if(!receipt.url)throw Error('Unconfirmed');
            receipt.status='published';
          }
        }catch{receipt.status='unconfirmed'}
        this.state.save();
        deliveryNotes.push(receipt.status==='published'?'Lark 文档：'+d.title+'\n'+receipt.url:receipt.status==='disabled'?'云文档创建关闭，文稿已保存在本机：'+j.documentArtifact:'云文档创建或群共享未确认'+(j.documentArtifact?'，文稿已保存在本机：'+j.documentArtifact:'')+'（检查文档、权限管理及元数据权限）');
      }
      if(deliveryNotes.length){const tail='\n\n'+deliveryNotes.join('\n');text=text.slice(0,Math.max(0,3000-tail.length))+tail;}
      const sent=await this.transport.send(destination,text,target);
      j.status='complete';j.replyId=sent;
      t.pending=target?{kind:target.isBot?'bot':'human',expectedSender:target.id,questionId:sent,question:text,createdAt:Date.now()}:null;
      t.status=target?(target.isBot?'waiting_agent':'waiting_human'):'complete';
      this.state.save();
    }catch(e){
      j.status=j.status==='sending'?'uncertain':this.active.signal.aborted?'cancelled':'failed';
      j.errorCode=j.status==='uncertain'?'send_uncertain':j.status==='cancelled'?'cancelled':stage;
      t.status=j.status;
      if(pending&&j.status==='failed'){t.pending={...pending};delete t.pending.claimedBy}
      this.state.save();
      // A verified requester should not be left waiting silently when its local Agent fails.
      // No raw errors, no external mentions; never resend an uncertain delivery.
      if(verified&&['history','runtime','artifact_save'].includes(stage)&&j.status==='failed'){
        j.status='sending';j.action='failure_notice';this.state.save();
        try{
          j.failureReplyId=await this.transport.send(m,'本次本地 Agent 处理失败，请 Bot 所属成员检查本机 Bot 状态后重试。',null);
          j.status='failed';
        }catch{j.status='uncertain';j.errorCode='failure_notice_uncertain'}
        t.status=j.status;this.state.save();
      }
      console.error('Job '+j.status+' ('+j.errorCode+'); inspect local bot status');
    }finally{try{attachmentContext?.cleanup?.()}catch{console.error('Attachment cleanup needs local review')}this.active=null}
  }
  async reconcilePending(){
    for(const t of Object.values(this.state.data.topics).filter(x=>x.pending&&!x.pending.claimedBy&&x.threadId).slice(0,20)){
      try{const history=await this.transport.history(t.threadId,{chatId:t.chatId,includeAttachments:this.projects.get(t.chatId)?.topicAttachments===true,recentOnly:true});for(const h of history){if(h.senderId!==t.pending?.expectedSender||(!h.replyToMessageId&&h.createTime<(t.pending?.createdAt??Date.now())))continue;this.accept({...h,chatId:t.chatId,chatType:'group',chatMode:'topic',threadId:t.threadId,rootId:t.rootId});}}catch{console.error('Pending history check unavailable');}
    }
  }
  pause(){this.paused=true;}
  cancel(){this.active?.abort();}
}
