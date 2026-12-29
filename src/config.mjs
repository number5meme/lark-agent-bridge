import fs from 'node:fs';
import path from 'node:path';
export const isId = (v,p) => typeof v === 'string' && new RegExp('^'+p+'_[A-Za-z0-9_-]{3,128}$').test(v) && !v.includes('REPLACE');
export function loadConfig(file='bridge.config.json', env=process.env) {
  const c=JSON.parse(fs.readFileSync(file,'utf8'));
  if (!isId(c.appId,'cli') || !env.LARK_APP_SECRET) throw Error('Configure appId and LARK_APP_SECRET.');
  if (!['https://open.larksuite.com','https://open.feishu.cn'].includes(c.domain)) throw Error('Invalid Lark domain');
  if (!Array.isArray(c.projects)||!c.projects.length) throw Error('At least one approved project is required');
  if (!['codex','command'].includes(c.runtime?.type)||typeof c.runtime.command!=='string') throw Error('Configure an explicit runtime command');
  if (c.runtime.acknowledgeReadScope!==true) throw Error('Read the security section and set acknowledgeReadScope=true to authorize trusted group read access.');
  const ids=new Set();
  c.projects=c.projects.map(p=>{
    if (!isId(p.chatId,'oc')||!isId(p.ownerOpenId,'ou')||ids.has(p.chatId)) throw Error('Invalid/duplicate project or owner ID');
    ids.add(p.chatId);
    if (!path.isAbsolute(p.workspace)||!fs.statSync(p.workspace).isDirectory()) throw Error('Workspace must be an existing absolute directory');
    if (!p.role||!p.name) throw Error('Project name and role required');
    const allowed=p.allowedUserOpenIds??[];
    if (!Array.isArray(allowed)||allowed.some(x=>!isId(x,'ou'))) throw Error('Invalid allowedUserOpenIds');
    return {...p,workspace:fs.realpathSync(p.workspace),allowedUserOpenIds:allowed,maxTurnsPerTopic:Math.min(50,Math.max(1,p.maxTurnsPerTopic??20)),maxHandoffsPerTopic:Math.min(8,Math.max(0,p.maxHandoffsPerTopic??3))};
  });
  c.stateDir=path.resolve(path.dirname(path.resolve(file)),c.stateDir??'.state');
  c.runtime.timeoutSeconds=Math.min(900,Math.max(10,c.runtime.timeoutSeconds??180));
  return c;
}
