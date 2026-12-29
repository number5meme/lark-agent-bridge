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
import {botStatus,launchBackground,stopBackground,workerControl} from './daemon.mjs';
import {makeRuntime} from './runtime.mjs';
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
  if(['bot:start','bot:stop','bot:status'].includes(cmd)){
    const c=JSON.parse(fs.readFileSync(configFile(),'utf8'));
    const dir=statePath(c.stateDir??'.state',root);
    let result;
    if(cmd==='bot:status')result=botStatus(dir);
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
    console.log(JSON.stringify({projectSessions:state.projectSessions??{},topics:Object.values(state.topics).map(t=>({key:t.key,status:t.status,turns:t.turns,handoffs:t.handoffs})),jobs:Object.values(state.jobs).map(({id,status})=>({id,status}))},null,2));
    return;
  }
  if(!['start','doctor','login'].includes(cmd)){console.log('Usage: node src/cli.mjs init|credentials|discover|doctor|login|start|status|bot:start|bot:stop|bot:status [config.json]');return}
  const config=loadConfig(configFile());
  fs.mkdirSync(config.stateDir,{recursive:true,mode:0o700});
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
    // Receive and inspect read-only API capabilities, no messages sent.
    try{
      const identity=await transport.connect(()=>{});
      console.log('Bot authenticated: '+identity.name+' ('+identity.openId+')');
      for(const p of config.projects){
        const d=await transport.directory(p.chatId);
        const owner=d.roster.some(x=>!x.isBot&&x.id===p.ownerOpenId);
        const registered=d.entries.some(x=>x.botId===identity.openId&&x.ownerId===p.ownerOpenId);
        console.log(p.name+': directory '+d.entries.length+' valid entries; owner '+(owner?'found':'missing')+'; own registration '+(registered?'found':'missing'));
        if(!owner||!registered)process.exitCode=1;
      }
    }finally{await transport.close()}return;
  }
  const state=new State(config.stateDir);
  const identity={appId:config.appId,domain:config.domain,runtime:config.runtime.type,command:config.runtime.command,projects:config.projects.map(p=>({chatId:p.chatId,workspace:p.workspace,ownerOpenId:p.ownerOpenId})).sort((a,b)=>a.chatId.localeCompare(b.chatId))};
  const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const binding=digest({...identity,authMode:config.runtime.authMode});
  const legacyIsolated=config.runtime.authMode==='isolated'&&state.data.binding===digest(identity);
  if(state.data.binding&&state.data.binding!==binding&&!legacyIsolated){state.close();throw Error('State binding changed; use a new stateDir rather than reusing sessions')}
  state.data.binding=binding;state.save();
  let bridge,control,stopping=false,reconcileTimer;
  const early=[];
  async function stop(){
    if(stopping)return;stopping=true;control?.stopping();clearInterval(reconcileTimer);
    bridge?.cancel();await transport.close().catch(()=>{});await bridge?.drain();control?.close();state.close();
  }
  process.once('SIGINT',()=>void stop());process.once('SIGTERM',()=>void stop());
  try{
    control=workerControl(config.stateDir,stop);
    const bot=await transport.connect(m=>{if(stopping)return;if(!bridge){if(early.length<200)early.push(m);return}bridge.accept(m)});
    if(stopping){await transport.close().catch(()=>{});return}
    bridge=new Bridge({config,state,runtime:makeRuntime(config,config.stateDir),transport,botId:bot.openId});
    bridge.restore();for(const m of early)bridge.accept(m);
    void bridge.reconcilePending();reconcileTimer=setInterval(()=>void bridge.reconcilePending(),60000);reconcileTimer.unref();
    control.ready();
    console.log('Lark Agent Bridge connected as '+bot.name);
  }catch(e){await stop();throw e}
}
main().catch(()=>{console.error('Bridge command failed. Check configuration, saved bot credential (npm run credentials), permissions, runtime login and local state lock.');process.exitCode=1});
