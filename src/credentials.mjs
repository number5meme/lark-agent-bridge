import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {Writable} from 'node:stream';
import {confinedPath,projectRoot} from './project-path.mjs';
import {isId} from './config.mjs';

const domains={'https://open.larksuite.com':'lark','https://open.feishu.cn':'feishu'};
function credentialPath(config,root){
  if(!isId(config.appId,'cli')||!Object.hasOwn(domains,config.domain))throw Error('Configure appId and Lark domain first.');
  return confinedPath(root,'.state/credentials/'+domains[config.domain]+'-'+config.appId+'.json');
}
function checkSecret(secret){
  if(typeof secret!=='string'||!secret||secret.length>1024||/[\s\x00-\x1f\x7f]/.test(secret))throw Error('Invalid App Secret');
  return secret;
}
export function storedSecret(config,root=projectRoot){
  const file=credentialPath(config,root);
  let fd;
  try{
    fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.size>4096||(process.platform!=='win32'&&(stat.mode&0o077)))throw Error('Credential file must be private and regular');
    return checkSecret(JSON.parse(fs.readFileSync(fd,'utf8')).appSecret);
  }catch(e){if(e.code==='ENOENT')return null;throw e}
  finally{if(fd!==undefined)fs.closeSync(fd)}
}
export function resolveSecret(config,env=process.env,root=projectRoot){
  const secret=storedSecret(config,root)??(env.LARK_APP_SECRET?checkSecret(env.LARK_APP_SECRET):null);
  if(!secret)throw Error('Bot credential not configured; run npm run credentials once.');
  return secret;
}
export function saveSecret(config,secret,{replace=false,root=projectRoot}={}){
  checkSecret(secret);
  const file=credentialPath(config,root);
  fs.mkdirSync(confinedPath(root,'.state/credentials'),{recursive:true,mode:0o700});
  const tmp=confinedPath(root,'.state/credentials/'+randomUUID()+'.tmp');
  try{
    fs.writeFileSync(tmp,JSON.stringify({appSecret:secret}),{mode:0o600,flag:'wx'});
    // Atomic initial creation must not overwrite a previously configured key.
    if(replace)fs.renameSync(tmp,file);
    else fs.linkSync(tmp,file);
  }finally{try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e}}
}
export async function promptSecret(input=process.stdin,output=process.stdout){
  if(!input.isTTY)throw Error('Open a local terminal and run npm run credentials; do not paste secrets into chat.');
  const silent=new Writable({write(_chunk,_encoding,callback){callback()}});
  const rl=createInterface({input,output:silent,terminal:true,historySize:0});
  try{
    return await new Promise((resolve,reject)=>{
      rl.once('line',resolve);
      rl.once('SIGINT',()=>reject(Error('Credential entry cancelled')));
      rl.once('close',()=>reject(Error('Credential entry cancelled')));
      output.write('Paste Lark App Secret (hidden), then press Enter: ');
    }).then(s=>checkSecret(s.trim()));
  }finally{rl.close();output.write('\n')}
}
