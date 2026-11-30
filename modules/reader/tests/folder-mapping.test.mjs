import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as url from 'node:url';
import {folderSource, sourceStatus} from '../src/folder-source.js';
import {scanFolder} from '../src/course.js';
import {courseIdentity} from '../src/course-form.js';
import {MappedCourses, mappedManifest} from '../src/mapped-courses.js';

const id='20261130081923-mapping';
const pdf=Buffer.concat([Buffer.from('%PDF-1.7\n'),Buffer.alloc(8*1024*1024,32),Buffer.from('\n%%EOF\n')]);

async function fixture(t) {
  const base=await fs.promises.mkdtemp(path.join(os.tmpdir(),'yzc-mapping-'));
  t.after(()=>fs.promises.rm(base,{recursive:true,force:true}));
  const directory=path.join(base,'万维钢·《现代思维工具100讲》');
  await fs.promises.mkdir(path.join(directory,'01 模块','02 单元'),{recursive:true});
  await fs.promises.writeFile(path.join(directory,'01 模块','02 单元','开篇.md'),'# 开篇\n\n![配图](../../picture.png)\n\n[表格](../../附件.xlsx)\n');
  await fs.promises.writeFile(path.join(directory,'picture.png'),'image fixture');
  await fs.promises.writeFile(path.join(directory,'附件.xlsx'),'attachment fixture');
  await fs.promises.writeFile(path.join(directory,'阅读.pdf'),pdf);
  await fs.promises.writeFile(path.join(directory,'未引用.tmp'),'ignore');
  const counts={bytes:0,files:[]};
  const promises=Object.create(fs.promises);
  promises.open=async (file,...args)=>{
    const handle=await fs.promises.open(file,...args);
    const read=handle.read.bind(handle);
    handle.read=async (...inputs)=>{const result=await read(...inputs);counts.bytes+=result.bytesRead;counts.files.push(path.basename(file));return result;};
    return handle;
  };
  const source=folderSource({promises,constants:fs.constants},path,url);
  const root=await source.authorize(directory);
  const scan=async previous=>{
    const result=await source.scan(root);
    return scanFolder(result.files,undefined,previous,{root:result.root,metadataOnly:true,allowEmpty:!!previous});
  };
  return {base,directory,root,source,counts,scan};
}

test('mapped course checks metadata without reading unchanged large files and indexes referenced attachments',async t=>{
  const {scan,counts,directory}=await fixture(t);
  const first=await scan();
  assert.deepEqual(courseIdentity(first),{title:'现代思维工具100讲',author:'万维钢'});
  assert.equal(first.entries.length,2);
  assert.deepEqual(new Set(first.resources.map(item=>item.path)),new Set(['picture.png','附件.xlsx']));
  assert.deepEqual(first.skipped,['未引用.tmp']);
  assert.ok(counts.bytes>=pdf.length);
  const manifest=await mappedManifest(first,undefined,id);
  assert.equal(JSON.stringify(manifest).includes(directory),false);
  assert.ok(manifest.articles.every(article=>article.file===undefined));
  counts.bytes=0;
  counts.files.length=0;
  const second=await scan(manifest);
  assert.equal(counts.bytes,0);
  assert.equal(second.fingerprint,first.fingerprint);
  await fs.promises.writeFile(path.join(directory,'新内容.md'),'# 新课');
  const third=await scan(manifest);
  assert.deepEqual(counts.files,['新内容.md']);
  assert.equal(third.entries.length,3);
});

test('mapped course preserves identity across location changes and retries an incomplete PDF',async t=>{
  const {scan,root}=await fixture(t);
  const previous=await mappedManifest(await scan(),undefined,id);
  const note=previous.articles.find(article=>article.format==='MD');
  const reading=previous.articles.find(article=>article.format==='PDF');
  const owned='assets/yzc-reader/books/'+id+'/source/course/old.pdf';
  reading.file=owned;
  await fs.promises.rename(path.join(root,'01 模块','02 单元','开篇.md'),path.join(root,'移动.md'));
  await fs.promises.writeFile(path.join(root,'阅读.pdf'),'%PDF-1.7\n');
  const next=await mappedManifest(await scan(previous),previous,id);
  assert.equal(next.articles.find(article=>article.path==='移动.md').id,note.id);
  const pending=next.articles.find(article=>article.id===reading.id);
  assert.equal(pending.pending,true);
  assert.equal(pending.file,owned);
  await fs.promises.writeFile(path.join(root,'阅读.pdf'),pdf);
  const recovered=await mappedManifest(await scan(next),next,id);
  assert.equal(recovered.articles.find(article=>article.path==='阅读.pdf').id,reading.id);
  assert.equal(recovered.articles.find(article=>article.id===reading.id).revisions[0].file,owned);
  await fs.promises.unlink(path.join(root,'阅读.pdf'));
  const missing=await mappedManifest(await scan(recovered),recovered,id);
  assert.equal(missing.articles.find(article=>article.id===reading.id).missing,true);
});

test('folder permission survives recreating the adapter and does not follow links out of the grant',async t=>{
  const {root,base,source}=await fixture(t);
  const outside=path.join(base,'outside');
  await fs.promises.mkdir(outside);
  await fs.promises.writeFile(path.join(outside,'secret.md'),'outside');
  await fs.promises.symlink(outside,path.join(root,'链接'),process.platform==='win32'?'junction':'dir');
  const restarted=folderSource(fs,path,url);
  assert.equal(await restarted.check(root),root);
  await assert.rejects(source.original(root,'../outside/secret.md'),{code:'EACCES'});
  await assert.rejects(source.original(root,'链接/secret.md'),{code:'EACCES'});
  const {files}=await restarted.scan(root);
  assert.ok(files.every(file=>!file.webkitRelativePath.includes('secret')));
  const pdfURL=await restarted.fileURL(root,'阅读.pdf');
  assert.equal(url.fileURLToPath(pdfURL),path.join(root,'阅读.pdf'));
  assert.equal(sourceStatus({code:'EACCES'}),'unavailable');
  assert.equal(sourceStatus({code:'ENOENT'}),'missing');
  await fs.promises.rename(root,root+' detached');
  await assert.rejects(restarted.check(root),{code:'ENOENT'});
  await fs.promises.rename(root+' detached',root);
  assert.equal(await restarted.check(root),root);
});

test('concurrent mapped refreshes announce new identities once and retain previous reading state',async t=>{
  const {scan,root,source}=await fixture(t);
  const before=await mappedManifest(await scan(),undefined,id);
  const md=before.articles.find(article=>article.format==='MD');
  const book={id,kind:'系列课程',status:'正在阅读',progress:50};
  const state={course:{articles:{[md.id]:{completed:true,bookmarks:[{id:'keep'}]}}}};
  const service=new MappedCourses({books:[book],state:async()=>state},source);
  service.records.set(id,{mode:'mapped',root,manifest:before,unseen:[]});
  service.write=async (id,next)=>{service.records.set(id,next);};
  let writes=0;
  service.publishIndex=async()=>{writes++;};
  await fs.promises.writeFile(path.join(root,'后续.md'),'# 下一课');
  const first=service.refresh(book),second=service.refresh(book);
  assert.equal(first,second);
  assert.equal((await first).added,1);
  assert.equal((await service.refresh(book)).added,0);
  assert.equal(writes,1);
  assert.equal(book.newArticles,1);
  assert.equal(book.progress,33.33);
  assert.equal(state.course.articles[md.id].bookmarks[0].id,'keep');
  await service.opened(book);
  assert.equal(book.newArticles,0);
  await fs.promises.rename(root,root+' disconnected');
  assert.equal((await service.refresh(book)).unavailable,true);
  assert.equal(book.localFile,'missing');
  assert.equal((await service.record(id)).manifest.articles.length,3);
  await fs.promises.rename(root+' disconnected',root);
  assert.equal((await service.refresh(book)).added,0);
  assert.equal(book.localFile,'present');
});
