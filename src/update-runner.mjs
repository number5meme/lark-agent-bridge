import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadConfig,isId} from './config.mjs';
import {resolveSecret} from './credentials.mjs';
import {LarkTransport} from './lark.mjs';
import {updateInstallation} from './self-update.mjs';
import {configPath} from './project-path.mjs';
process.umask(0o077);
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [file,chatId,messageId,senderId]=process.argv.slice(2);
async function main(){
  if(!isId(chatId,'oc')||!isId(messageId,'om')||!isId(senderId,'ou'))throw Error('Invalid update request');
  const configFile=configPath(file,root),config=loadConfig(configFile);
  const project=config.projects.find(p=>p.chatId===chatId);
  if(!project||project.remoteUpdates===false||project.allowedUserOpenIds.length&&senderId!==project.ownerOpenId&&!project.allowedUserOpenIds.includes(senderId))throw Error('Unapproved update group or member');
  // REST-only sender for completion; never open another event receiver.
  const transport=new LarkTransport(config,resolveSecret(config,process.env,root));
  try{
    const members=await transport.members(chatId);
    if(!members.some(m=>m.id===senderId&&!m.isBot)||!members.some(m=>m.id===project.ownerOpenId&&!m.isBot))throw Error('Unverified group member');
    const result=await updateInstallation({root,stateDir:config.stateDir,configFile});
    const short=result.commit?.slice(0,7)??'';
    const text=result.status==='updated'?'Bridge 已更新至 '+short+'，Bot 已重新连接。':
      result.status==='current'?'Bridge 已是最新版 '+short+'。':
      result.status==='busy'?'已有更新正在执行，或上次更新锁需要本地检查。':
      result.status==='rolled_back'?'更新未通过启动检查，已恢复原版本 '+short+' 并重新连接。':
      result.status==='failed'?'Bridge 未完成更新（'+result.phase+'），请检查本机更新状态；未覆盖本地修改。':
      'Bridge 更新后需要本地恢复检查（'+result.phase+'），请 Bot 所属成员查看本机状态。';
    console.log(JSON.stringify({result:result.status,phase:result.phase,commit:result.commit}));
    // The target is the same verified originating group and exact message.
    // If delivery is uncertain, do not retry.
    await transport.send({chatId,messageId},text,null);
  }finally{await transport.close().catch(()=>{})}
}
main().catch(()=>{console.error('Bridge update runner failed; inspect local Bot status.');process.exitCode=1});
