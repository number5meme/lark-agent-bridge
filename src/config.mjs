import fs from 'node:fs';
import path from 'node:path';
import {configPath,statePath,projectRoot} from './project-path.mjs';
import {normalizeThreadContext} from './thread-context.mjs';
export const isId = (v,p) => typeof v === 'string' && new RegExp('^'+p+'_[A-Za-z0-9_-]{3,128}$').test(v) && !v.includes('REPLACE');
export function loadConfig(file='bridge.config.json', env=process.env, root=projectRoot) {
  const c=JSON.parse(fs.readFileSync(configPath(file,root),'utf8'));
  if (!isId(c.appId,'cli')) throw Error('Configure appId.');
  if (!['https://open.larksuite.com','https://open.feishu.cn'].includes(c.domain)) throw Error('Invalid Lark domain');
  if (!Array.isArray(c.projects)||!c.projects.length) throw Error('At least one approved project is required');
  if (!['codex','command'].includes(c.runtime?.type)||typeof c.runtime.command!=='string') throw Error('Configure an explicit runtime command');
  c.runtime.authMode??='existing';
  if (!['existing','isolated'].includes(c.runtime.authMode)) throw Error('Invalid runtime authMode');
  if (c.runtime.acknowledgeReadScope!==true) throw Error('Read the security section and set acknowledgeReadScope=true to authorize trusted group read access.');
  const ids=new Set();
  c.projects=c.projects.map(p=>{
    if (!isId(p.chatId,'oc')||!isId(p.ownerOpenId,'ou')||ids.has(p.chatId)) throw Error('Invalid/duplicate project or owner ID');
    ids.add(p.chatId);
    if (!path.isAbsolute(p.workspace)||!fs.statSync(p.workspace).isDirectory()) throw Error('Workspace must be an existing absolute directory');
    if (!p.role||!p.name) throw Error('Project name and role required');
    if(p.remoteUpdates!==undefined&&typeof p.remoteUpdates!=='boolean')throw Error('Invalid remoteUpdates');
    for(const key of ['sendArtifacts','createDocuments'])if(p[key]!==undefined&&typeof p[key]!=='boolean')throw Error('Invalid '+key);
    if(p.topicAttachments!==undefined&&typeof p.topicAttachments!=='boolean')throw Error('Invalid topicAttachments');
    const allowed=p.allowedUserOpenIds??[];
    if (!Array.isArray(allowed)||allowed.some(x=>!isId(x,'ou'))) throw Error('Invalid allowedUserOpenIds');
    return {...p,sendArtifacts:p.sendArtifacts!==false,createDocuments:p.createDocuments!==false,remoteUpdates:p.remoteUpdates!==false,topicAttachments:p.topicAttachments===true,threadContext:normalizeThreadContext(p.threadContext,c.runtime,p.workspace),workspace:fs.realpathSync(p.workspace),allowedUserOpenIds:allowed,maxTurnsPerTopic:Math.min(50,Math.max(1,p.maxTurnsPerTopic??20)),maxHandoffsPerTopic:Math.min(8,Math.max(0,p.maxHandoffsPerTopic??3))};
  });
  c.stateDir=statePath(c.stateDir??'.state',root);
  c.runtime.timeoutSeconds=Math.min(900,Math.max(10,c.runtime.timeoutSeconds??180));
  return c;
}
