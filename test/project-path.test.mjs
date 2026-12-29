import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {projectRoot,confinedPath,configPath,statePath} from '../src/project-path.mjs';
const testRoot=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(testRoot,{recursive:true,mode:0o700});
test('config and state contained under project root',()=>{
  assert.equal(configPath(),path.join(projectRoot,'bridge.config.json'));
  assert.equal(statePath('.state/instance'),path.join(projectRoot,'.state','instance'));
  for(const input of ['/tmp/outside','../outside','.state/../../elsewhere','src'])assert.throws(()=>statePath(input));
  assert.throws(()=>configPath('/tmp/bridge.config.json'));
  assert.throws(()=>configPath('README.md'));
});
test('state storage cannot escape through a symlink',t=>{
  const dir=fs.mkdtempSync(path.join(testRoot,'path-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.symlinkSync(projectRoot,path.join(dir,'.state'),'dir');
  assert.throws(()=>statePath('.state',dir),/Symlink/);
  fs.unlinkSync(path.join(dir,'.state'));fs.mkdirSync(path.join(dir,'.state'));
  fs.symlinkSync(projectRoot,path.join(dir,'.state','redirect'),'dir');
  assert.throws(()=>statePath('.state/redirect/child',dir),/Symlink/);
});
