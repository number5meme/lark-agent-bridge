import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const projectRoot=fs.realpathSync(path.dirname(path.dirname(fileURLToPath(import.meta.url))));

// Files controlled by the bridge must remain within its own project directory.
// Reject path traversal and existing symlinks rather than resolving through them.
export function confinedPath(root,input){
  root=fs.realpathSync(root);
  if(typeof input!=='string'||!input.trim())throw Error('Invalid project path');
  const resolved=path.resolve(root,input),relative=path.relative(root,resolved);
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('Path must remain inside the bridge project directory');
  let current=root;
  for(const part of relative.split(path.sep)){
    current=path.join(current,part);
    try{if(fs.lstatSync(current).isSymbolicLink())throw Error('Symlink is not allowed for bridge storage')}
    catch(e){if(e.code!=='ENOENT')throw e}
  }
  return resolved;
}
export function configPath(file='bridge.config.json',root=projectRoot){
  const result=confinedPath(root,file),relative=path.relative(fs.realpathSync(root),result);
  if(relative!=='bridge.config.json'&&!(relative.startsWith('.state'+path.sep)&&path.basename(relative)==='bridge.config.json'))
    throw Error('Configuration must be bridge.config.json or an instance config under .state/');
  return result;
}
export function statePath(input='.state',root=projectRoot){
  const result=confinedPath(root,input),relative=path.relative(fs.realpathSync(root),result);
  if(relative!=='.state'&&!relative.startsWith('.state'+path.sep))throw Error('State directory must be .state/ or a subdirectory');
  return result;
}
