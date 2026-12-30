import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {storedSecret,resolveSecret,saveSecret,promptSecret} from './credentials.mjs';
import {loadConfig,isId} from './config.mjs';
import {configPath,statePath,confinedPath} from './project-path.mjs';
import {State} from './state.mjs';
import {Bridge} from './bridge.mjs';
import {LarkTransport} from './lark.mjs';
import {botStatus,launchBackground,stopBackground,workerControl,acquireAppLock} from './daemon.mjs';
import {makeRuntime} from './runtime.mjs';
import {launchUpdate} from './self-update.mjs';
import {cleanupInterruptedAttachments} from './topic-attachments.mjs';
import {bindManagement,managementPending,decideCapability,notifyCapabilities,managementThreadIds} from './management.mjs';
process.umask(0o077);
const [cmd='help',...args]=process.argv.slice(2);
const flags=args.filter(x=>x.startsWith('--'));
const file=args.find(x=>!x.startsWith('--'))??'bridge.config.json';
const chatId=flags.find(x=>x.startsWith('--chat='))?.slice(7);
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configFile=()=>configPath(file,root);
async function main(){
  if(cmd==='init'){
    const target=configFile();
    fs.copyFileSync(path.join(root,'bridge.config.example.json'),target,fs.constants.COPYFILE_EXCL);
    console.log('Created '+target+'; fill App ID and run npm run credentials once.');
    return;
  }
  if(cmd==='credentials'||cmd==='discover'){
    const config=JSON.parse(fs.readFileSync(configFile(),'utf8'));
    if(cmd==='credentials'){
      const replace=flags.includes('--replace');
      if(storedSecret(config,root)&&!replace){console.log('Bot credential already saved; no further input needed.');return}
      const secret=process.env.LARK_APP_SECRET||await promptSecret();
      saveSecret(config,secret,{replace,root});
      console.log('Bot credential saved locally. Future commands reuse it automatically.');return;
    }
    if(chatId&&!isId(chatId,'oc'))throw Error('Invalid chat ID');
    const transport=new LarkTransport({...config,projects:chatId?[{chatId}]:[]},resolveSecret(config,process.env,root));
    try{console.log(JSON.stringify(await transport.discover(chatId),null,2))}
    finally{await transport.close()}
    return;
  }
  if(cmd==='event:verify'){
    // For initial app setup only, when the Lark console explicitly requires
    // a live connection before publishing. Do not consume or answer messages.
    const c=JSON.parse(fs.readFileSync(configFile(),'utf8'));
    const secret=resolveSecret(c,process.env,root);
    const transport=new LarkTransport({...c,projects:[]},secret);
    const release=acquireAppLock(root,c.appId,c.domain);
    let finish;
    const done=new Promise(resolve=>{finish=resolve});
    process.once('SIGINT',finish);process.once('SIGTERM',finish);
    let timer;
    try{
      await transport.connect(()=>{});
      console.log('Connected for initial event verification. Save the subscription in Lark now; press Ctrl-C when done (expires in 3 minutes).');
      timer=setTimeout(finish,180000);
      await done;
    }finally{clearTimeout(timer);process.removeListener('SIGINT',finish);process.removeListener('SIGTERM',finish);try{await transport.close()}finally{release()}}
    return;
  }
  if(['bot:start','bot:stop','bot:status'].includes(cmd)){
    const c=JSON.parse(fs.readFileSync(configFile(),'utf8'));
    const dir=statePath(c.stateDir??'.state',root);
    let result;
    if(cmd==='bot:status'){
      result=botStatus(dir);
      if(fs.existsSync(dir)){
        const stateFile=confinedPath(dir,'state.json');
        if(fs.existsSync(stateFile)){
          const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
          const last=Object.values(state.jobs??{}).at(-1);
          if(last)result.lastJob={status:last.status,errorCode:last.errorCode,receivedAt:last.receivedAt};
        }
      }
    }
    else if(cmd==='bot:stop')result=await stopBackground(dir);
    else {
      const current=botStatus(dir);
      if(current.status==='ready')result=current;
      else {
        const config=loadConfig(configFile());
        try{resolveSecret(config,process.env,root)}catch{
          console.error('Bot credential missing or invalid. Run npm run credentials once in a local terminal; do not paste the key in chat.');process.exitCode=1;return;
        }
        result=await launchBackground(dir,process.execPath,[fileURLToPath(import.meta.url),'start',configFile()],{cwd:root});
      }
    }
    console.log(JSON.stringify(result,null,2));
    if(cmd==='bot:start'&&result.status!=='ready'||cmd==='bot:stop'&&result.status!=='stopped'||cmd==='bot:status'&&result.status==='unknown')process.exitCode=1;
    return;
  }
  if(cmd==='status'){
    const c=JSON.parse(fs.readFileSync(configFile(),'utf8'));
    const dir=statePath(c.stateDir??'.state',root);
    const state=JSON.parse(fs.readFileSync(confinedPath(dir,'state.json'),'utf8'));
    console.log(JSON.stringify({projectSessions:state.projectSessions??{},topics:Object.values(state.topics).map(t=>({key:t.key,status:t.status,turns:t.turns,handoffs:t.handoffs})),jobs:Object.values(state.jobs).map(({id,status,errorCode,receivedAt})=>({id,status,errorCode,receivedAt}))},null,2));
    return;
  }
  if(!['start','doctor','login','threads','management:bind','management:pending','management:decide'].includes(cmd)){console.log('Usage: node src/cli.mjs init|credentials|discover|event:verify|doctor|login|threads|management:bind|management:pending|management:decide|start|status|bot:start|bot:stop|bot:status [config.json]');return}
  const config=loadConfig(configFile());
  fs.mkdirSync(config.stateDir,{recursive:true,mode:0o700});
  const stateFile=confinedPath(config.stateDir,'state.json');
  const workerIds=()=>{
    const s=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):{};
    return [...Object.values(s.projectSessions??{}),...(s.retiredContextSessions??[]),...Object.values(s.topics??{}).map(t=>t.sessionId)].filter(Boolean);
  };
  const flag=name=>flags.find(x=>x.startsWith('--'+name+'='))?.slice(name.length+3);
  if(cmd==='management:bind'){
    const result=await bindManagement(config,{threadId:flag('thread'),command:flag('codex'),manual:flags.includes('--manual'),replace:flags.includes('--replace'),threadLabel:flag('label'),excluded:workerIds(),root});
    console.log(JSON.stringify(result,null,2));return;
  }
  if(cmd==='management:pending'){console.log(JSON.stringify(managementPending(config,root),null,2));return}
  if(cmd==='management:decide'){
    const chosen=chatId??(config.projects.length===1?config.projects[0].chatId:null);
    console.log(JSON.stringify(decideCapability(config,{chatId:chosen,capability:flag('capability'),decision:flag('decision')},root),null,2));return;
  }
  if(cmd==='threads'){
    if(config.runtime.type!=='codex'||config.runtime.authMode==='isolated')throw Error('Thread discovery requires existing Codex authentication');
    const project=chatId?config.projects.find(p=>p.chatId===chatId):config.projects.length===1?config.projects[0]:null;
    if(!project)throw Error('Select one configured project with --chat');
    const excluded=[...workerIds(),...managementThreadIds(config.stateDir)];
    const rt=makeRuntime(config,config.stateDir);
    const explicit=flags.find(x=>x.startsWith('--thread='))?.slice(9);
    if(explicit){console.log(JSON.stringify(await rt.inspectThread(project.workspace,explicit,excluded),null,2));return}
    const threads=await rt.discoverThreads(project.workspace,excluded);
    console.log(JSON.stringify({project:project.name,threads:threads.map(t=>({...t,approved:project.threadContext.enabled&&(project.threadContext.mode==='workspace'||project.threadContext.threadIds.includes(t.id.toLowerCase()))}))},null,2));
    return;
  }
  if(cmd==='login'){
    if(config.runtime.type!=='codex')throw Error('Configured runtime does not use Codex login');
    const rt=makeRuntime(config,config.stateDir);
    const options={cwd:root,stdio:'inherit',env:rt.env};
    const status=spawnSync(config.runtime.command,[...rt.flags,'login','status'],options);
    if(status.status===0){console.log('Existing runtime authentication is ready; no new login needed.');return}
    // Only the explicitly invoked login command can start interactive authentication.
    const p=spawnSync(config.runtime.command,[...rt.flags,'login'],options);
    process.exitCode=p.status??1;return;
  }
  const transport=new LarkTransport(config,resolveSecret(config,process.env,root));
  if(cmd==='doctor'){
    // REST-only inspection; never compete with the live receiver.
    try{
      const identity=await transport.identity();
      console.log('Bot authenticated: '+identity.name+' ('+identity.openId+')');
      for(const p of config.projects){
        const d=await transport.directory(p.chatId);
        const owner=d.roster.some(x=>!x.isBot&&x.id===p.ownerOpenId);
        const registered=d.entries.some(x=>x.botId===identity.openId&&x.ownerId===p.ownerOpenId);
        console.log(p.name+': directory '+d.entries.length+' valid entries; owner '+(owner?'found':'missing')+'; own registration '+(registered?'found':'missing'));
        if(!owner){console.log('Owner missing: run discover for this group and confirm the correct owner.');process.exitCode=1}
        if(!registered){const member=d.roster.find(x=>x.isBot&&x.id===identity.openId);console.log(member?'Bot announcement registration is missing or names do not match; use the exact group member names.':'Bot is not visible in the group roster; add it to the selected group or check permissions.');process.exitCode=1}
      }
    }finally{await transport.close()}return;
  }
  let releaseAppLock,state;
  try{
    releaseAppLock=acquireAppLock(root,config.appId,config.domain);
    state=new State(config.stateDir);
    try{cleanupInterruptedAttachments(config.stateDir)}catch{console.error('Interrupted attachment cache needs local review')}
  }catch(e){releaseAppLock?.();throw e}
  const identity={appId:config.appId,domain:config.domain,runtime:config.runtime.type,command:config.runtime.command,projects:config.projects.map(p=>({chatId:p.chatId,workspace:p.workspace,ownerOpenId:p.ownerOpenId})).sort((a,b)=>a.chatId.localeCompare(b.chatId))};
  const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const binding=digest({...identity,authMode:config.runtime.authMode});
  const legacyIsolated=config.runtime.authMode==='isolated'&&state.data.binding===digest(identity);
  if(state.data.binding&&state.data.binding!==binding&&!legacyIsolated){state.close();releaseAppLock();throw Error('State binding changed; use a new stateDir rather than reusing sessions')}
  state.data.binding=binding;state.save();
  let bridge,control,connectPromise,stopping=false,reconcileTimer,managementTimer,notifying=false;
  const early=[];
  async function stop({drainCurrent=false}={}){
    if(stopping)return;stopping=true;control?.stopping();clearInterval(reconcileTimer);clearInterval(managementTimer);
    bridge?.pause();if(!drainCurrent)bridge?.cancel();
    await connectPromise?.catch(()=>{});await bridge?.drain();await transport.close().catch(()=>{});control?.close();state.close();releaseAppLock();
  }
  process.once('SIGINT',()=>void stop());process.once('SIGTERM',()=>void stop());
  try{
    control=workerControl(config.stateDir,stop,{connectionState:()=>transport.connectionState()});
    connectPromise=transport.connect(m=>{if(stopping)return;if(!bridge){if(early.length<200)early.push(m);return}bridge.accept(m)});
    const bot=await connectPromise;
    if(stopping)return;
    bridge=new Bridge({config,state,runtime:makeRuntime(config,config.stateDir),transport,botId:bot.openId,maintenance:m=>launchUpdate(root,configFile(),m)});
    bridge.restore();for(const m of early)bridge.accept(m);
    void bridge.reconcilePending();reconcileTimer=setInterval(()=>void bridge.reconcilePending(),60000);reconcileTimer.unref();
    control.ready();
    const checkManagement=async()=>{
      if(stopping||notifying)return;notifying=true;
      try{const currentConfig=loadConfig(configFile());if(currentConfig.stateDir===config.stateDir&&currentConfig.appId===config.appId)await notifyCapabilities(currentConfig,{root,excluded:workerIds()})}
      catch{console.error('Local capability notification pending; inspect management:pending')}
      finally{notifying=false}
    };
    void checkManagement();managementTimer=setInterval(()=>void checkManagement(),5*60000);managementTimer.unref();
    console.log('Lark Agent Bridge connected as '+bot.name);
  }catch(e){await stop();throw e}
}
main().catch(e=>{
  const message=String(e?.message??'');
  const known=message.match(/^Lark API error (?:[0-9]+|missing response)$/)?.[0];
  console.error(known??(message==='Lark app already has a receiver in this installation'?'This Bot already has a running receiver; stop the other instance first.':'Bridge command failed. Check configuration, saved bot credential, permissions, runtime login and local state lock.'));
  process.exitCode=1;
});
