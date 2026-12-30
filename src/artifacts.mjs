import fs from 'node:fs';
import path from 'node:path';
import {confinedPath, projectRoot} from './project-path.mjs';

const MAX_FILES=5, MAX_FILE=512*1024, MAX_TOTAL=1024*1024;
const textExtensions=new Set(['.md','.txt','.csv','.tsv','.json','.yaml','.yml','.html','.svg']);
const binaryExtensions=new Set(['.png','.jpg','.jpeg','.webp','.pdf','.docx','.xlsx','.pptx']);
const secretPattern=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b)/;

// Basic signature validation avoids obvious extension/byte mismatches; it is
// not a full document parser and does not execute or open generated formats.
function matchesBinary(ext,bytes){
  const hex=bytes.subarray(0,8).toString('hex');
  if(ext==='.png')return hex==='89504e470d0a1a0a';
  if(ext==='.jpg'||ext==='.jpeg')return hex.startsWith('ffd8ff');
  if(ext==='.webp')return bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
  if(ext==='.pdf')return bytes.subarray(0,5).toString()==='%PDF-';
  return hex.startsWith('504b0304'); // Open XML is a ZIP container.
}

export function validateArtifacts(input=[]){
  if(!Array.isArray(input)||input.length>MAX_FILES)throw Error('Invalid artifact list');
  let total=0;const names=new Set();
  return input.map(a=>{
    if(!a||typeof a.name!=='string'||typeof a.content!=='string'||!['utf8','base64'].includes(a.encoding))throw Error('Invalid artifact');
    const name=a.name.normalize('NFC'),folded=name.toLowerCase(),ext=path.extname(name).toLowerCase();
    if(name.length>100||name.trim()!==name||!/^[\p{L}\p{N}]/u.test(name)||!/^[\p{L}\p{N} ._-]+$/u.test(name)||name.includes('..')||names.has(folded)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
      throw Error('Invalid or duplicate artifact filename');
    if(a.encoding==='utf8'&&!textExtensions.has(ext)||a.encoding==='base64'&&!binaryExtensions.has(ext))throw Error('Unsupported artifact format');
    if(a.encoding==='base64'&&(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(a.content)))throw Error('Invalid artifact encoding');
    const bytes=Buffer.from(a.content,a.encoding);
    if(a.encoding==='base64'&&(bytes.toString('base64')!==a.content||!matchesBinary(ext,bytes)))throw Error('Invalid binary artifact content');
    if(!bytes.length||bytes.length>MAX_FILE||(total+=bytes.length)>MAX_TOTAL)throw Error('Artifact size limit exceeded');
    if(secretPattern.test(name)||secretPattern.test(bytes.toString('utf8')))throw Error('Secret-pattern artifact suppressed');
    names.add(folded);
    return {name,encoding:a.encoding,content:a.content};
  });
}

// The agent never receives a writable shell sandbox. The trusted bridge writes
// validated file data only, under unique directories belonging to this group.
export function saveArtifacts(chatId,input,root=projectRoot){
  const objects=validateArtifacts(input);
  if(!objects.length)return [];
  if(typeof chatId!=='string'||!/^oc_[A-Za-z0-9_-]{3,128}$/.test(chatId))throw Error('Invalid artifact group');
  const group=confinedPath(root,path.join('artifacts',chatId));
  fs.mkdirSync(group,{recursive:true,mode:0o700});
  const dir=fs.mkdtempSync(path.join(confinedPath(root,path.join('artifacts',chatId)),'turn-'));
  try{
    for(const a of objects){
      const destination=confinedPath(dir,a.name);
      fs.writeFileSync(destination,Buffer.from(a.content,a.encoding),{mode:0o600,flag:'wx'});
    }
  }catch(e){
    // Remove only the newly-created batch; never overwrite previous artifacts.
    fs.rmSync(dir,{recursive:true,force:true});throw e;
  }
  return objects.map(a=>path.relative(root,path.join(dir,a.name)).split(path.sep).join('/'));
}
