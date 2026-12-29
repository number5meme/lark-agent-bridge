import {createLarkChannel} from '@larksuite/channel';
import {announcementText,legacyAnnouncementText,parseDirectory} from './directory.mjs';
function check(r){if(r?.code!==0)throw Error('Lark API error '+(r?.code??'missing response'));return r.data??{}}
export class LarkTransport {
  constructor(config,secret){
    this.channel=createLarkChannel({
      appId:config.appId,appSecret:secret,domain:config.domain,transport:'websocket',
      policy:{groupAllowlist:config.projects.map(p=>p.chatId),dmMode:'disabled',requireMention:false,respondToMentionAll:false,botLoopGuard:{enabled:true,maxBotMentions:5,windowMs:60000,onTrip:'reject'}},
      safety:{chatQueue:{enabled:false},batch:{text:{delayMs:0,maxMessages:1},media:{delayMs:0,maxItems:1}}},
      resolveChatMode:true,resolveSenderNames:false,respectProxyEnv:true,httpTimeoutMs:15000,handshakeTimeoutMs:15000,
      loggerLevel:0,
    });
  }
  async connect(handler){this.channel.on('message',handler);this.channel.on('error',()=>console.error('Lark transport error; run doctor for permissions/network'));await this.channel.connect();return this.channel.getBotIdentity()}
  async close(){await this.channel.disconnect()}
  async directory(chatId) {
    const client=this.channel.rawClient;
    const [members,bots,info]=await Promise.all([this.channel.getChatMembers(chatId),this.channel.getChatBots(chatId),client.docx.v1.chatAnnouncement.get({path:{chat_id:chatId}})]);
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
    const list=chatId?await this.channel.getChatMembers(chatId):await this.channel.listChats();
    return list.map(({id,name})=>({id,name}));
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
