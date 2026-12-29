import {createLarkChannel} from '@larksuite/channel';
import {announcementText,legacyAnnouncementText,parseDirectory} from './directory.mjs';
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
export class LarkTransport {
  constructor(config,secret){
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
  async history(threadId) {
    if(!threadId?.startsWith('omt_'))return [];
    const page=check(await this.channel.rawClient.im.v1.message.list({params:{container_id_type:'thread',container_id:threadId,page_size:40,sort_type:'ByCreateTimeDesc'}}));
    return (page.items??[]).filter(x=>!x.deleted&&x.msg_type==='text').reverse().map(x=>{
      let content='';try{content=JSON.parse(x.body?.content??'{}').text??''}catch{}
      return {messageId:x.message_id,senderId:x.sender?.id,senderType:x.sender?.sender_type,content:String(content).slice(0,2000),threadId:x.thread_id??threadId,rootId:x.root_id,replyToMessageId:x.parent_id,createTime:Number(x.create_time??0),mentionedBot:(x.mentions??[]).some(v=>v.id===this.channel.getBotIdentity().openId)}
    });
  }
  async send(message,text,target) {
    // Never allow generated text to inject mentions; only structured verified destinations.
    const clean=text.replace(/</g,'＜').replace(/>/g,'＞').slice(0,3000);
    const result=await this.channel.send(message.chatId,{text:clean},{replyTo:message.messageId,replyInThread:true,resolveMentionsInText:false,...(target?{mentions:[{key:'@'+target.name,openId:target.id,name:target.name,isBot:target.isBot}]}:{})});
    if(!result?.messageId)throw Error('Lark send not confirmed');
    return result.messageId;
  }
}
