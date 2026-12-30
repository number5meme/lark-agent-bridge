import {createLarkChannel} from '@larksuite/channel';
import {announcementText,legacyAnnouncementText,parseDirectory} from './directory.mjs';
import {validateArtifacts} from './artifacts.mjs';
import {validateDocuments,documentBlocks} from './documents.mjs';
import {resourcesFromHistory} from './topic-attachments.mjs';
function check(r){if(r?.code!==0)throw Error('Lark API error '+(r?.code??'missing response'));return r.data??{}}
async function pages(fetch){
  const items=[];let token;const seen=new Set();
  for(let i=0;i<20;i++){
    const data=check(await fetch(token));
    if(data.items!==undefined&&!Array.isArray(data.items))throw Error('Invalid Lark list response');
    items.push(...(data.items??[]));
    if(!data.has_more)return items;
    token=data.page_token;
    if(!token||seen.has(token))throw Error('Incomplete Lark pagination');
    seen.add(token);
  }
  throw Error('Lark list exceeded page limit');
}
// Bound the request, not each ordinary message. Preserve the root and the
// latest complete messages if an exceptionally large topic exceeds the budget.
export const TOPIC_HISTORY_BYTES=256*1024;
const TOPIC_PAGE_SIZE=40,MAX_TOPIC_PAGES=100,TOPIC_READ_MS=45_000;
const plain=v=>typeof v==='string'?v:'';
function postText(body,mentions=[]){
  const render=node=>{
    if(!node||typeof node!=='object')return '';
    const value=plain(node.text);
    switch(node.tag){
      case 'img': return '[image]';
      case 'file': case 'media': return '[attachment]';
      case 'at': {
        const mention=mentions.find(x=>x.id===node.user_id||x.key===node.user_id);
        return '@'+(plain(node.user_name)||plain(mention?.name)||(node.user_id==='all'?'all':'member'));
      }
      case 'hr': return '\n---\n';
      case 'code_block': return '\n```'+plain(node.language)+'\n'+value+'\n```\n';
      case 'a': return value&&node.href&&value!==node.href?value+' ('+plain(node.href)+')':value||plain(node.href);
      default: return value;
    }
  };
  const variants=Array.isArray(body?.content)?[body]:Object.values(body??{}).filter(x=>Array.isArray(x?.content));
  const out=variants.map(v=>[plain(v.title),...v.content.map(row=>Array.isArray(row)?row.map(render).join(''):'')].filter(x=>x!=='').join('\n'));
  return [...new Set(out)].join('\n\n');
}
function withHistoryStatus(rows,status,reasons=[]){
  Object.defineProperty(rows,'topicHistoryStatus',{value:{status,reasons},enumerable:false});
  return rows;
}
function validHistoryMessage(x,threadId,chatId){
  return x&&typeof x.message_id==='string'&&!x.deleted&&(!x.chat_id||!chatId||x.chat_id===chatId)&&(!x.thread_id||x.thread_id===threadId);
}
function relevantHistoryType(x,includeAttachments){
  return ['text','post'].includes(x.msg_type)||includeAttachments&&['file','image'].includes(x.msg_type);
}
export class LarkTransport {
  constructor(config,secret){
    this.projectChatIds=new Set(config.projects.map(p=>p.chatId));
    this.channel=createLarkChannel({
      appId:config.appId,appSecret:secret,domain:config.domain,transport:'websocket',
      policy:{groupAllowlist:config.projects.map(p=>p.chatId),dmMode:'disabled',requireMention:false,respondToMentionAll:false,botLoopGuard:{enabled:true,maxBotMentions:5,windowMs:60000,onTrip:'reject'}},
      safety:{chatQueue:{enabled:false},batch:{text:{delayMs:0,maxMessages:1},media:{delayMs:0,maxItems:1}}},
      resolveChatMode:true,resolveSenderNames:false,respectProxyEnv:true,httpTimeoutMs:15000,handshakeTimeoutMs:15000,
      keepalive:{enabled:true},
      connectTimeoutMs:20000,loggerLevel:0,
    });
  }
  async connect(handler){this.channel.on('message',handler);this.channel.on('error',()=>console.error('Lark transport error; run doctor for permissions/network'));await this.channel.connect();return this.channel.getBotIdentity()}
  async close(){await this.channel.disconnect()}
  connectionState(){return this.channel.getConnectionStatus()?.state??'idle'}
  async identity(){
    // REST only: opening another WebSocket for the same app splits event delivery.
    const r=await this.channel.rawClient.request({url:'/open-apis/bot/v3/info',method:'GET'});
    if(r?.code!==0||!r.bot?.open_id)throw Error('Cannot read bot identity');
    return {openId:r.bot.open_id,name:r.bot.app_name??'bot'};
  }
  async members(chatId){
    const rows=await pages(token=>this.channel.rawClient.im.v1.chatMembers.get({path:{chat_id:chatId},params:{member_id_type:'open_id',page_size:100,...(token?{page_token:token}:{})}}));
    return rows.filter(r=>r.member_id).map(r=>({id:r.member_id,name:r.name,isBot:false}));
  }
  async bots(chatId){
    const r=await this.channel.rawClient.request({url:'/open-apis/im/v1/chats/'+encodeURIComponent(chatId)+'/members/bots',method:'GET'});
    const data=check(r),items=data.items??r.items??[];if(!Array.isArray(items))throw Error('Invalid Lark bot list response');
    return items.filter(r=>r.bot_id).map(r=>({id:r.bot_id,name:r.bot_name,isBot:true}));
  }
  async directory(chatId) {
    const client=this.channel.rawClient;
    const [members,bots,info]=await Promise.all([this.members(chatId),this.bots(chatId),client.docx.v1.chatAnnouncement.get({path:{chat_id:chatId}})]);
    const roster=[...members,...bots];
    const meta=check(info);
    let text;
    if(meta.announcement_type==='doc'){
      text=legacyAnnouncementText(check(await client.im.v1.chatAnnouncement.get({path:{chat_id:chatId}})).content);
    }else if(meta.announcement_type==='docx'){
      const blocks=[];let token;
      for(let i=0;i<20;i++){
        const page=check(await client.docx.v1.chatAnnouncementBlock.list({path:{chat_id:chatId},params:{page_size:100,revision_id:meta.revision_id,...(token?{page_token:token}:{})}}));
        blocks.push(...(page.items??[])); if(!page.has_more){token=undefined;break}token=page.page_token;if(!token)throw Error('Incomplete announcement pagination');
      }
      if(token)throw Error('Announcement too large');
      text=announcementText(blocks);
    }else throw Error('Unknown announcement type');
    return {entries:parseDirectory(text,roster),roster};
  }
  async discover(chatId){
    // Explicit read-only discovery before the full project config exists.
    if(chatId)return (await this.members(chatId)).map(({id,name})=>({id,name}));
    const rows=await pages(token=>this.channel.rawClient.im.v1.chat.list({params:{page_size:100,...(token?{page_token:token}:{})}}));
    return rows.filter(r=>r.chat_id).map(r=>({id:r.chat_id,name:r.name??''}));
  }
  topicHistoryItem(x,threadId,chatId,includeAttachments){
    let body={};try{body=JSON.parse(x.body?.content??'{}')}catch{}
    const resources=includeAttachments?resourcesFromHistory(x.msg_type,body):[];
    const labels=resources.map(r=>'[attachment: '+(r.fileName??'image')+']').join(' ');
    const content=x.msg_type==='text'?plain(body?.text):x.msg_type==='post'?[postText(body,x.mentions??[]),labels].filter(Boolean).join('\n'):labels;
    return {messageId:x.message_id,chatId:x.chat_id??chatId,senderId:x.sender?.id,senderType:x.sender?.sender_type,content,threadId:x.thread_id??threadId,rootId:x.root_id,replyToMessageId:x.parent_id,createTime:Number(x.create_time??0),mentionedBot:(x.mentions??[]).some(v=>v.id===this.channel.getBotIdentity().openId),rawContentType:x.msg_type,...(includeAttachments?{resources}:{})};
  }
  async history(threadId,{includeAttachments=false,chatId,rootId,recentOnly=false,signal}={}) {
    if(!threadId?.startsWith('omt_'))return withHistoryStatus([],'current_only');
    const client=this.channel.rawClient.im.v1.message;
    const rows=[],seen=new Set(),tokens=new Set(),reasons=new Set();
    let root=null,token,budget=TOPIC_HISTORY_BYTES,firstPage=true,complete=false;
    const started=Date.now();
    // The first 40 raw messages retain the previously approved attachment
    // scope; older pages are text context only, never attachment candidates.
    const add=(x,allowResources)=>{
      if(!validHistoryMessage(x,threadId,chatId)||seen.has(x.message_id))return;
      seen.add(x.message_id);
      if(!relevantHistoryType(x,allowResources))return;
      const item=this.topicHistoryItem(x,threadId,chatId,allowResources);
      if(!item.content&&!item.resources?.length){
        if(['text','post'].includes(x.msg_type))reasons.add('message_content_unavailable');
        return;
      }
      if(rootId&&x.message_id===rootId){root=item;return}
      const size=Buffer.byteLength(JSON.stringify(item),'utf8')+1;
      if(size>budget){reasons.add('context_budget');return}
      budget-=size;rows.push(item);
    };
    for(let i=0;i<(recentOnly?1:MAX_TOPIC_PAGES);i++){
      if(signal?.aborted)throw Error('Cancelled');
      if(Date.now()-started>TOPIC_READ_MS){reasons.add('pagination_timeout');break}
      let page;
      try{page=check(await client.list({params:{container_id_type:'thread',container_id:threadId,page_size:TOPIC_PAGE_SIZE,sort_type:'ByCreateTimeDesc',...(token?{page_token:token}:{})}}));
        if(!Array.isArray(page.items))throw Error('Invalid topic list');
      }catch{reasons.add('history_unavailable');break}
      if(signal?.aborted)throw Error('Cancelled');
      for(const x of page.items)add(x,firstPage&&includeAttachments);
      firstPage=false;
      if(!page.has_more){complete=true;break}
      if(recentOnly)break;
      if(reasons.has('context_budget'))break;
      token=page.page_token;
      if(!token||tokens.has(token)){reasons.add('incomplete_pagination');break}
      tokens.add(token);
    }
    if(!recentOnly){
      if(!complete&&!reasons.size)reasons.add('page_limit');
      // A verified event root is the only permitted single-message lookup.
      // Do not resolve arbitrary message IDs or recover older attachments.
      if(rootId&&!root&&!seen.has(rootId)&&/^om_[A-Za-z0-9_-]{3,128}$/.test(rootId)&&chatId&&Date.now()-started<TOPIC_READ_MS){
        try{
          const data=check(await client.get({path:{message_id:rootId}}));
          const x=(data.items??[]).find(x=>x.message_id===rootId&&x.chat_id===chatId&&(!x.thread_id||x.thread_id===threadId)&&(!x.root_id||x.root_id===rootId));
          if(x)add(x,false);
        }catch{reasons.add('root_unavailable')}
      }
      if(rootId&&!root)reasons.add('root_unavailable');
    }
    if(signal?.aborted)throw Error('Cancelled');
    if(root){
      // Keep the root first, then the most recent messages that fit.
      let size=Buffer.byteLength(JSON.stringify(root),'utf8')+1;
      if(size>TOPIC_HISTORY_BYTES){
        root={...root,content:root.content.slice(0,Math.floor(TOPIC_HISTORY_BYTES/8))+'\n[topic root truncated: context budget]'};
        size=Buffer.byteLength(JSON.stringify(root),'utf8')+1;reasons.add('context_budget');
      }
      while(rows.length&&size>budget){budget+=Buffer.byteLength(JSON.stringify(rows.pop()),'utf8')+1;reasons.add('context_budget')}
    }
    // The API returns newest first; reverse for chronological order and
    // keep a separately resolved root at the front.
    rows.reverse();
    if(root)rows.unshift(root);
    return withHistoryStatus(rows,recentOnly?'recent':reasons.size?(rows.length?'partial':'unavailable'):'complete',[...reasons]);
  }
  async downloadTopicResource(messageId,fileKey,type){
    // Message resource API, not the app-uploaded file endpoint. The trusted
    // caller has selected these IDs from a verified current topic.
    if(!/^om_[A-Za-z0-9_-]{3,128}$/.test(messageId)||!/^(?:file|img)_[A-Za-z0-9_-]{3,200}$/.test(fileKey)||!['file','image'].includes(type))throw Error('Invalid message resource');
    const r=await this.channel.rawClient.im.v1.messageResource.get({path:{message_id:messageId,file_key:fileKey},params:{type}});
    if(typeof r?.getReadableStream!=='function')throw Error('Resource stream unavailable');
    const headers=r.headers??{},length=Number(headers['content-length']??headers['Content-Length']);
    return {stream:r.getReadableStream(),length:Number.isFinite(length)?length:undefined,contentType:headers['content-type']??headers['Content-Type']};
  }
  assertDeliveryTopic(message){
    if(!this.projectChatIds?.has(message.chatId)||!/^om_[A-Za-z0-9_-]{3,128}$/.test(message.messageId)||message.chatType!=='group'||(message.chatMode!=='topic'&&!message.threadId))throw Error('Invalid delivery topic');
  }
  async sendArtifact(message,artifact){
    this.assertDeliveryTopic(message);
    const [a]=validateArtifacts([artifact]);
    const client=this.channel.rawClient.im.v1;
    const upload=await client.file.create({data:{file_type:'stream',file_name:a.name,file:Buffer.from(a.content,a.encoding)}});
    if(!/^file_[A-Za-z0-9_-]{3,200}$/.test(upload?.file_key??''))throw Error('File upload not confirmed');
    // Native file message, to the verified original topic only. No arbitrary path.
    const sent=check(await client.message.reply({path:{message_id:message.messageId},data:{msg_type:'file',content:JSON.stringify({file_key:upload.file_key}),reply_in_thread:true}}));
    if(!sent.message_id)throw Error('File reply not confirmed');
    return sent.message_id;
  }
  async createTopicDocument(message,document,{onCreated=()=>{},signal}={}){
    this.assertDeliveryTopic(message);
    const [d]=validateDocuments([document]);
    const checkAbort=()=>{if(signal?.aborted)throw Error('Cancelled')};
    const client=this.channel.rawClient,drive=client.drive.v1,docx=client.docx.v1;
    checkAbort();
    // No content is written until public link access has been closed.
    const created=check(await docx.document.create({data:{title:d.title}})).document;
    const id=created?.document_id;
    if(!/^[A-Za-z0-9_-]{8,128}$/.test(id??''))throw Error('Document create not confirmed');
    onCreated(id);
    checkAbort();
    const permission={path:{token:id},params:{type:'docx'}};
    const privacy=check(await drive.permissionPublic.patch({...permission,data:{link_share_entity:'closed',share_entity:'only_full_access',external_access:false}})).permission_public;
    if(privacy?.link_share_entity!=='closed'||privacy?.share_entity!=='only_full_access'||privacy?.external_access!==false)throw Error('Document private access not confirmed');
    // Ask for the actual tenant URL, not a guessed workspace domain.
    checkAbort();
    const meta=check(await drive.meta.batchQuery({data:{request_docs:[{doc_token:id,doc_type:'docx'}],with_url:true}})).metas?.find(x=>x.doc_token===id&&x.doc_type==='docx');
    const url=new URL(meta?.url??'');
    if(url.protocol!=='https:'||url.username||url.password||!/(^|\.)(larksuite\.com|feishu\.cn)$/.test(url.hostname)||url.pathname!=='/docx/'+id)throw Error('Document URL not confirmed');
    const blocks=documentBlocks(d.content);
    for(let i=0;i<blocks.length;i+=50){
      checkAbort();
      if(i)await new Promise(r=>setTimeout(r,400));
      checkAbort();
      const children=blocks.slice(i,i+50);
      const written=check(await docx.documentBlockChildren.create({path:{document_id:id,block_id:id},data:{index:-1,children},params:{document_revision_id:-1}}));
      if(written.children?.length!==children.length)throw Error('Document contents not confirmed');
    }
    checkAbort();
    const shared=check(await drive.permissionMember.batchCreate({path:{token:id},params:{type:'docx',need_notification:false},data:{members:[{member_type:'openchat',member_id:message.chatId,type:'chat',perm:'view'}]}}));
    if(!shared.members?.some(m=>m.member_type==='openchat'&&m.member_id===message.chatId&&m.perm==='view'))throw Error('Group document access not confirmed');
    return url.href;
  }
  async send(message,text,target) {
    // Never allow generated text to inject mentions; only structured verified destinations.
    const clean=text.replace(/</g,'＜').replace(/>/g,'＞').slice(0,3000);
    const result=await this.channel.send(message.chatId,{text:clean},{replyTo:message.messageId,replyInThread:true,resolveMentionsInText:false,...(target?{mentions:[{key:'@'+target.name,openId:target.id,name:target.name,isBot:target.isBot}]}:{})});
    if(!result?.messageId)throw Error('Lark send not confirmed');
    return result.messageId;
  }
}
