import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {projectRoot,confinedPath} from '../src/project-path.mjs';
import {saveArtifacts,validateArtifacts} from '../src/artifacts.mjs';
import {validateResult} from '../src/runtime.mjs';
const testRoot=confinedPath(projectRoot,'.state/test-tmp');fs.mkdirSync(testRoot,{recursive:true,mode:0o700});
const entry=(name='Report.md',content='report',encoding='utf8')=>({name,content,encoding});
function root(t){const dir=fs.mkdtempSync(path.join(testRoot,'artifacts-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir}
test('artifact filenames and size checked, ordinary responses remain compatible',()=>{
  const r={kind:'answer',text:'ok',target:''};
  assert.deepEqual(validateResult(r).artifacts,[]);
  for(const name of ['../report.md','/tmp/report.md','nested/foo.md','.env','report.exe','Report..md','NUL.md','report\\x.md'])assert.throws(()=>validateArtifacts([entry(name)]));
  assert.throws(()=>validateArtifacts([entry(),entry('report.MD')]));
  assert.throws(()=>validateArtifacts([entry('Report.md','x'.repeat(512*1024+1))]));
  assert.throws(()=>validateArtifacts([entry('Report.md','-----BEGIN PRIVATE KEY-----')]));
  assert.throws(()=>validateArtifacts([entry('report.pdf','not base64','base64')]));
  assert.throws(()=>validateResult({...r,kind:'ask_human',artifacts:[entry()]}));
});
test('artifact batches stay local and never replace previous files',t=>{
  const dir=root(t);
  const [one]=saveArtifacts('oc_group',[entry()],dir);
  const [two]=saveArtifacts('oc_group',[entry('Report.md','new')],dir);
  const [other]=saveArtifacts('oc_other',[entry()],dir);
  assert.notEqual(one,two);assert.notEqual(one,other);
  assert.equal(fs.readFileSync(path.join(dir,one),'utf8'),'report');
  assert.equal(fs.readFileSync(path.join(dir,two),'utf8'),'new');
  assert.equal(fs.statSync(path.join(dir,two)).mode&0o777,0o600);
  assert.throws(()=>saveArtifacts('../bad',[entry()],dir));
});
test('symlink outside project cannot be used as artifact root',t=>{
  const dir=root(t),outside=root(t);
  fs.symlinkSync(outside,path.join(dir,'artifacts'),'dir');
  assert.throws(()=>saveArtifacts('oc_group',[entry()],dir),/Symlink/);
  assert.equal(fs.readdirSync(outside).length,0);
});
test('generic adapter can return file data without changing read-only contract',()=>{
  assert.deepEqual(validateResult({kind:'answer',text:'ok',target:'',artifacts:[entry()]}).artifacts,[entry()]);
});

test('binary artifacts are saved byte-for-byte and reject wrong format',t=>{
  const dir=root(t);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH9sAAAAASUVORK5CYII=','base64');
  const [file]=saveArtifacts('oc_group',[entry('image.png',png.toString('base64'),'base64')],dir);
  assert.deepEqual(fs.readFileSync(path.join(dir,file)),png);
  assert.throws(()=>saveArtifacts('oc_group',[entry('image.pdf',png.toString('base64'),'base64')],dir),/binary artifact/);
});
