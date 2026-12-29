import fs from 'node:fs';
import path from 'node:path';
import {confinedPath} from './project-path.mjs';
export class State {
  constructor(dir,{lock=true}={}) {
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    this.file=confinedPath(dir,'state.json');
    this.lockPath=confinedPath(dir,'bridge.lock');
    this.tmp=confinedPath(dir,'state.json.tmp');
    if(lock) {
      this.lock=fs.openSync(this.lockPath,'wx',0o600);
      fs.writeFileSync(this.lock,String(process.pid));
    }
    try {
      this.data=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):{version:1,jobs:{},topics:{}};
      if(this.data.version!==1)throw Error('Unknown state version');
      // Running may have completed externally before a crash; never blindly repeat.
      for(const j of Object.values(this.data.jobs)) if(['running','sending'].includes(j.status)) j.status='uncertain';
      this.save();
    } catch(e){this.close();throw e}
  }
  save() {
    const tmp=confinedPath(path.dirname(this.file),'state.json.tmp');
    const fd=fs.openSync(tmp,'w',0o600);
    try { fs.writeFileSync(fd,JSON.stringify(this.data)); fs.fsyncSync(fd); } finally {fs.closeSync(fd);}
    fs.renameSync(tmp,this.file);
  }
  close(){if(this.lock!==undefined){fs.closeSync(this.lock);this.lock=undefined;fs.unlinkSync(this.lockPath)}}
}
