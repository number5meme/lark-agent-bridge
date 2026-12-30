import test from 'node:test';
import assert from 'node:assert/strict';
import {LarkTransport,TOPIC_HISTORY_BYTES} from '../src/lark.mjs';
import {buildPrompt} from '../src/runtime.mjs';

const group='oc_group',thread='omt_topic',root='om_root';
const message=(id,n,type='text',body={text:'comment '+n},extra={})=>({message_id:id,chat_id:group,thread_id:thread,root_id:id===root?undefined:root,create_time:String(n),sender:{id:'ou_member',sender_type:'user'},msg_type:type,body:{content:JSON.stringify(body)},...extra});
const page=(items,page_token)=>({code:0,data:{items,has_more:Boolean(page_token),page_token}});
function fixture(pages,rootResponse){
 const calls=[],transport=Object.create(LarkTransport.prototype);
 transport.channel={getBotIdentity:()=>({openId:'ou_bot'}),rawClient:{im:{v1:{message:{
   list:async req=>{calls.push({type:'list',...req});const value=pages.shift();if(value instanceof Error)throw value;return value},
   get:async req=>{calls.push({type:'get',...req});return rootResponse}
 }}}}};
 return {transport,calls};
}
test('paginates entire current topic, root first, all plain and rich text without old per-message cap',async()=>{
 const rows=Array.from({length:86},(_,i)=>message('om_'+(i+1),i+1));
 const long='长正文'.repeat(2200);
 rows[6]=message('om_7',7,'text',{text:long});
 rows[7]=message('om_8',8,'post',{zh_cn:{title:'设计讨论',content:[[{tag:'text',text:'第一行'},{tag:'a',text:'链接',href:'https://example.test'}],[{tag:'code_block',language:'js',text:'const a=1;'},{tag:'at',user_name:'Alice'}]]}});
 rows[11]=message('om_12',12,'file',{file_key:'file_older',file_name:'old.pdf'});
 rows[80]=message('om_81',81,'file',{file_key:'file_recent',file_name:'new.pdf'});
 const desc=[...rows].reverse();
 const f=fixture([page(desc.slice(0,40),'next'),page([...desc.slice(40,80),desc[39],message('om_bad',99,'text',{text:'outside secret'},{chat_id:'oc_other'})],'last'),page([...desc.slice(80),message(root,0,'post',{title:'主话题',content:[[{tag:'text',text:'原始需求'}]]}),message('om_deleted',0,'text',{text:'deleted'},{deleted:true}),message('om_other',9,'text',{text:'another topic'},{thread_id:'omt_other'})])]);
 const h=await f.transport.history(thread,{chatId:group,rootId:root,includeAttachments:true});
 assert.deepEqual(h.topicHistoryStatus,{status:'complete',reasons:[]});
 assert.equal(h[0].messageId,root);assert.equal(h[0].content,'主话题\n原始需求');
 assert.equal(h.find(x=>x.messageId==='om_7').content,long);
 assert.match(h.find(x=>x.messageId==='om_8').content,/设计讨论\n第一行链接[\s\S]*const a=1;[\s\S]*@Alice/);
 assert.equal(h.length,86);assert.equal(h.at(-1).messageId,'om_86');
 assert(!JSON.stringify(h).includes('file_older'));assert(h.some(x=>x.resources?.some(r=>r.fileKey==='file_recent')));
 assert(!JSON.stringify(h).includes('outside secret'));assert(!JSON.stringify(h).includes('another topic'));assert(!h.some(x=>x.messageId==='om_deleted'));
 assert.deepEqual(f.calls.map(c=>c.params.page_token),[undefined,'next','last']);
 for(const c of f.calls){assert.equal(c.params.container_id_type,'thread');assert.equal(c.params.container_id,thread)}
 const prompt=buildPrompt({project:{name:'P',role:'dev'},message:{content:'@Bot总结'},history:h,topicHistoryStatus:h.topicHistoryStatus,directory:[]});
 assert(prompt.includes(long));assert(prompt.includes('原始需求'));assert(!prompt.includes('file_recent'));assert(prompt.includes('"status":"complete"'));
});
test('root fallback fetches precisely the event root, never root resources or another topic',async()=>{
 const f=fixture([page([message('om_comment',1)])],{code:0,data:{items:[message(root,0,'post',{title:'root title',content:[[{tag:'text',text:'root body'},{tag:'img',image_key:'img_old'}]]}),message('om_unrelated',0,'text',{text:'outside'})]}});
 const h=await f.transport.history(thread,{chatId:group,rootId:root,includeAttachments:true});
 assert.equal(h[0].messageId,root);assert.match(h[0].content,/root body/);assert.equal(h[0].resources,undefined);assert.equal(h.topicHistoryStatus.status,'complete');
 assert.deepEqual(f.calls[1],{type:'get',path:{message_id:root}});
 const bad=fixture([page([message('om_comment',1)])],{code:0,data:{items:[message(root,0,'text',{text:'other group'},{chat_id:'oc_other'})]}});
 const partial=await bad.transport.history(thread,{chatId:group,rootId:root});
 assert.deepEqual(partial.topicHistoryStatus,{status:'partial',reasons:['root_unavailable']});assert(!JSON.stringify(partial).includes('other group'));
});
test('missing or looping page tokens are partial, never falsely complete',async()=>{
 const f=fixture([page([message('om_1',1)],'loop'),page([message(root,0)],'loop')]);
 const h=await f.transport.history(thread,{chatId:group,rootId:root});
 assert.equal(h[0].messageId,root);assert.deepEqual(h.topicHistoryStatus,{status:'partial',reasons:['incomplete_pagination']});
 assert.equal(f.calls.length,2);
});
test('an API error preserves verified partial text, not an apparent complete transcript',async()=>{
 const f=fixture([page([message('om_1',1)],'next'),new Error('network')],{code:0,data:{items:[message(root,0)]}});
 const h=await f.transport.history(thread,{chatId:group,rootId:root});
 assert.equal(h[0].messageId,root);assert.equal(h.topicHistoryStatus.status,'partial');assert(h.topicHistoryStatus.reasons.includes('history_unavailable'));
});
test('bounded large topics preserve root and recent text, mark partial',async()=>{
 const big='x'.repeat(100_000);
 const f=fixture([page([message('om_recent',4,'text',{text:big}),message('om_mid',3,'text',{text:big}),message('om_old',2,'text',{text:big})],'next')],{code:0,data:{items:[message(root,0,'text',{text:big})]}});
 const h=await f.transport.history(thread,{chatId:group,rootId:root});
 assert.equal(h[0].messageId,root);assert.equal(h.at(-1).messageId,'om_recent');assert(h.topicHistoryStatus.reasons.includes('context_budget'));assert(Buffer.byteLength(JSON.stringify(h))<=TOPIC_HISTORY_BYTES+2);
 assert.equal(f.calls.length,2);assert.equal(f.calls[1].type,'get');
});
test('pending recovery remains one recent page, no historical fetch or unmentioned task',async()=>{
 const f=fixture([page([message('om_recent',1)],'next')]);
 const h=await f.transport.history(thread,{chatId:group,rootId:root,recentOnly:true});
 assert.equal(h.topicHistoryStatus.status,'recent');assert.equal(f.calls.length,1);
});
test('rich text is enabled independently of attachment permission',async()=>{
 const f=fixture([page([message(root,0,'post',{en_us:{title:'Root',content:[[{tag:'text',text:'requirements'},{tag:'img',image_key:'img_hidden'}]]}})])]);
 const h=await f.transport.history(thread,{chatId:group,rootId:root,includeAttachments:false});
 assert.match(h[0].content,/Root\nrequirements/);assert.equal(h[0].resources,undefined);assert(!JSON.stringify(h).includes('img_hidden'));
});
