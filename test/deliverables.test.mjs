import test from 'node:test';
import assert from 'node:assert/strict';
import {LarkTransport} from '../src/lark.mjs';
import {validateDocuments,documentBlocks} from '../src/documents.mjs';
import {validateResult} from '../src/runtime.mjs';
const message={chatId:'oc_group',messageId:'om_topic',chatType:'group',chatMode:'topic'};
const document={title:'Design Review',content:'# Summary\n- Item\n1. Decision'};
function fixture(){
  const calls=[],record=(name,response)=>async args=>{calls.push({name,args});return response};
  const id='Docx123456',url='https://tenant.larksuite.com/docx/'+id;
  const t=Object.create(LarkTransport.prototype); t.projectChatIds=new Set(['oc_group']);
  t.channel={rawClient:{im:{v1:{file:{create:record('upload',{file_key:'file_v2_test'})},message:{reply:record('reply',{code:0,data:{message_id:'om_file'}})}}},docx:{v1:{document:{create:record('create',{code:0,data:{document:{document_id:id}}})},documentBlockChildren:{create:record('blocks',{code:0,data:{children:[{},{},{}]}})}}},drive:{v1:{permissionPublic:{patch:record('privacy',{code:0,data:{permission_public:{link_share_entity:'closed',share_entity:'only_full_access',external_access:false}}})},meta:{batchQuery:record('meta',{code:0,data:{metas:[{doc_token:id,doc_type:'docx',url}]}})},permissionMember:{batchCreate:record('share',{code:0,data:{members:[{member_id:'oc_group',member_type:'openchat',perm:'view'}]}})}}}}};
  return {t,calls,id,url};
}
test('native file upload uses validated bytes, not a model-provided path, and replies in thread',async()=>{
  const {t,calls}=fixture();assert.equal(await t.sendArtifact(message,{name:'Report.md',encoding:'utf8',content:'hello'}),'om_file');
  assert.equal(calls[0].args.data.file.toString(),'hello');assert.equal(calls[1].args.path.message_id,'om_topic');assert.equal(calls[1].args.data.reply_in_thread,true);assert.deepEqual(JSON.parse(calls[1].args.data.content),{file_key:'file_v2_test'});
  await assert.rejects(t.sendArtifact({...message,chatId:'oc_other'},{name:'Report.md',encoding:'utf8',content:'hello'}));
  await assert.rejects(t.sendArtifact(message,{name:'../secrets.txt',encoding:'utf8',content:'hello'}));assert.equal(calls.length,2);
});
test('new doc privacy closed before any content, metadata verifies URL, only current group granted view',async()=>{
  const {t,calls,id,url}=fixture();let created;
  assert.equal(await t.createTopicDocument(message,document,{onCreated:x=>created=x}),url);assert.equal(created,id);
  assert.deepEqual(calls.map(x=>x.name),['create','privacy','meta','blocks','share']);
  assert.equal(calls[0].args.data.folder_token,undefined);
  assert.equal(calls[3].args.path.document_id,id);assert.deepEqual(calls[3].args.data.children,documentBlocks(document.content));
  assert.deepEqual(calls[4].args.data.members,[{member_type:'openchat',member_id:'oc_group',type:'chat',perm:'view'}]);
  assert.equal(calls[4].args.params.need_notification,false);
});
test('privacy or verified URL failure prevents content and share; other groups forbidden',async()=>{
  const {t,calls}=fixture();t.channel.rawClient.drive.v1.permissionPublic.patch=async()=>({code:0,data:{permission_public:{link_share_entity:'tenant_readable'}}});
  await assert.rejects(t.createTopicDocument(message,document));assert.deepEqual(calls.map(x=>x.name),['create']);
  await assert.rejects(t.createTopicDocument({...message,chatId:'oc_other'},document));assert.equal(calls.length,1);
  const f=fixture();f.t.channel.rawClient.drive.v1.meta.batchQuery=async()=>({code:0,data:{metas:[{doc_token:f.id,doc_type:'docx',url:'https://unrelated.com/docx/'+f.id}]}});
  await assert.rejects(f.t.createTopicDocument(message,document));assert.deepEqual(f.calls.map(x=>x.name),['create','privacy']);
});
test('document validation bounds, secret guard, no documents on handoffs',()=>{
  assert.throws(()=>validateDocuments([document,document]));assert.throws(()=>validateDocuments([{title:'Report',content:'-----BEGIN PRIVATE KEY-----'}]));
  assert.throws(()=>validateDocuments([{title:'Report',content:'x'.repeat(3001)}]));
  assert.throws(()=>validateResult({kind:'ask_human',text:'question',target:'',documents:[document]}));
});
