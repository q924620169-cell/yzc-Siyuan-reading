import {bookPaths, nodeID, safeAsset} from './model.js';
import {articleFormat, completion, courseFormat, courseTree, digest, naturalCompare, persistCourse, planUpdate, scanFolder} from './course.js';
import {materialize, sourceStatus} from './folder-source.js';
import {mappedAnnotationAsset} from './mapped-pdf.js';
import {sharedPath, syncLock, workspaceEntries, workspaceFile, workspaceJSON, writeVerifiedJSON, writeWorkspaceFile} from '../../../shared/light-sync.js';

const marker = id => bookPaths(id).assets + 'source/mapped-course.json';
export const isMapping = book => book.kind === '系列课程' && typeof book.file==='string' && book.file.endsWith('/'+book.id+'/source/mapped-course.json');
const privatePath = id => bookPaths(id).state + '/mapped.json';
const versions = article => (article.revisions || []).filter(revision => safeAsset(revision.file));
const portable = ({id,path,hash,format,title}) => ({id,path,hash,format,title});

export async function mappedManifest(scan, previous, id) {
  const plan = planUpdate(scan, previous);
  const occupied = new Set((previous?.articles || []).map(article => article.id));
  const articles = [];
  for (const item of plan.changes) {
    let articleID = item.prior?.id;
    if (!articleID) {
      for (let salt = 0; !articleID || occupied.has(articleID); salt++) {
        const hash = await digest(new Blob([id, '\n', item.path, '\n', String(salt)]));
        articleID = id.slice(0, 15) + hash.slice(0, 7);
      }
      occupied.add(articleID);
    }
    const revisions = versions(item.prior || {});
    if (safeAsset(item.prior?.file) && !revisions.some(revision => revision.file === item.prior.file)) {
      revisions.push({file:item.prior.file,hash:item.prior.hash,at:Date.now()});
    }
    articles.push({...portable({...item,id:articleID}),stamp:item.stamp,references:item.references,author:item.author,revisions,missing:false});
  }
  const pending = new Set(scan.failures.map(file => file.path));
  for (const article of plan.missing) {
    articles.push({...article,revisions:versions(article),missing:!pending.has(article.path)||!!article.missing,pending:pending.has(article.path)});
  }
  articles.sort((a,b) => naturalCompare(a.path,b.path));
  return {
    version:1,id,root:scan.root,fingerprint:scan.fingerprint,articles,
    resources:Object.fromEntries(scan.resources.map(({path,hash,stamp}) => [path,{hash,stamp}])),
    failures:scan.failures,
  };
}

export class MappedCourses {
  records = new Map();
  availability = new Map();
  failedScans = new Set();
  scans = new Map();

  constructor(library, source, signal) {
    this.library = library;
    this.source = source;
    this.signal = signal;
  }

  async record(id) {
    if (!this.records.has(id)) {
      const value = await workspaceJSON(privatePath(id), this.signal);
      if (value && (value.version !== 1 || !['mapped','copy'].includes(value.mode))) throw Error('本机课程关联无法读取');
      if (!this.records.has(id)) this.records.set(id, value);
    }
    return this.records.get(id);
  }

  async write(id, record) {
    if (this.library.deleted?.has(id)) throw Error('课程已删除');
    await writeVerifiedJSON(privatePath(id), {version:1,...record}, this.signal);
    this.records.set(id, record);
  }

  async sameRoot(root, exclude) {
    for (const book of this.library.books) {
      if (book.kind !== '系列课程'||book.id===exclude) continue;
      if ((await this.record(book.id))?.root === root) return book;
    }
  }

  paint(book, record, status) {
    const patch = {localFile:status,storageMode:record?.mode||'mapped',newArticles:record?.unseen?.length||0};
    if (record?.manifest) this.library.sync?.courseSizes.set(book.id,record.manifest.articles.length);
    this.availability.set(book.id,status);
    Object.assign(book,patch);
    const card = this.library.books.find(entry => entry.id===book.id);
    if (card && card!==book) Object.assign(card,patch);
    return status;
  }

  async localStatus(book) {
    if (book.kind !== '系列课程') return;
    const record = await this.record(book.id);
    if (!record && !isMapping(book)) return;
    if (record?.mode==='copy') {
      book.storageMode='copy';
      book.newArticles=0;
      return;
    }
    if (!record?.root || !this.source) return this.paint(book,record,'missing');
    let status;
    try {
      await this.source.check(record.root);
      status=record.manifest.articles.some(article=>!article.missing&&!article.pending) ? 'present' : 'missing';
    } catch (error) { status=sourceStatus(error); }
    return this.paint(book,record,status);
  }

  async scan(root, progress, previous, allowEmpty = false) {
    if (!this.source) throw Error('请在本机思源桌面版使用文件夹映射');
    const result = await this.source.scan(root);
    return scanFolder(result.files,progress,previous,{root:result.root,metadataOnly:true,allowEmpty});
  }

  async publishIndex(id, manifest) {
    // Each immutable version adds portable identities. No device directory or asset path is published.
    await this.library.sync?.registerCourse(id,manifest);
  }

  async previousIndex(book) {
    const sync=this.library.sync;
    if (!sync) return undefined;
    const baseline = await sync.courseIndex(book);
    const directory = sharedPath('reader','courses');
    const byID = new Map(baseline.articles.map(article=>[article.id,article]));
    for (const {name,isDir} of await workspaceEntries(directory,this.signal)) {
      if (isDir || !name.startsWith(book.id+'-') || !/-[a-f0-9]{64}\.json$/.test(name)) continue;
      const version = await workspaceJSON(directory+'/'+name,this.signal);
      if (version?.version!==1 || !Array.isArray(version.articles)) continue;
      for (const article of version.articles) {
        if (/^\d{14}-[a-z0-9]{7}$/.test(article.id) && !byID.has(article.id)) byID.set(article.id,article);
      }
    }
    return {articles:[...byID.values()]};
  }

  async add(root, scan, fields, cover) {
    return syncLock('course-root:'+root,async()=>{
      const existing=await this.sameRoot(root);
      if (existing) throw Error('这个文件夹已经在书房中，请使用「更新课程内容」');
      const id=nodeID();
      try {
        const manifest=await mappedManifest(scan,undefined,id);
        const file=marker(id);
        if (cover) fields={...fields,cover:await this.library.persist(cover,id,'cover')};
        await this.write(id,{mode:'mapped',root,manifest,unseen:[]});
        await this.publishIndex(id,manifest);
        await this.library.add({...fields,id,file,fingerprint:manifest.fingerprint,format:courseFormat(manifest.articles),
          kind:'系列课程',serial:'',status:'未开始',progress:0,lastRead:0});
        return this.library.books.find(book=>book.id===id);
      } catch (error) {
        await this.library.discardImport(id);
        this.records.delete(id);
        throw error;
      }
    });
  }

  refresh(book) {
    if (!this.scans.has(book.id)) {
      const job = syncLock('course-source:'+book.id,async()=>{
        const record=await this.record(book.id);
        if (record?.mode!=='mapped'||!this.source) return {added:0};
        let manifest;
        try {
          const scan=await this.scan(record.root,undefined,record.manifest,true);
          manifest=await mappedManifest(scan,record.manifest,book.id);
        } catch (error) {
          const status=sourceStatus(error),changed=!this.failedScans.has(book.id);
          this.failedScans.add(book.id);
          this.paint(book,record,status);
          return {added:0,unavailable:true,changed,error};
        }
        this.failedScans.delete(book.id);
        const oldIDs=new Set(record.manifest.articles.map(article=>article.id));
        const additions=manifest.articles.filter(article=>!oldIDs.has(article.id)&&!article.missing).map(article=>article.id);
        const unseen=[...new Set([...record.unseen,...additions])];
        const next={...record,manifest,unseen};
        if (JSON.stringify(record.manifest)!==JSON.stringify(manifest)) {
          await this.publishIndex(book.id,manifest);
          await this.write(book.id,next);
        }
        this.paint(book,next,manifest.articles.some(article=>!article.missing&&!article.pending)?'present':'missing');
        await this.applyProgress(book,manifest);
        return {added:additions.length,pending:manifest.failures.length,missing:manifest.articles.filter(article=>article.missing).length};
      }).finally(()=>this.scans.delete(book.id));
      this.scans.set(book.id,job);
    }
    return this.scans.get(book.id);
  }

  async applyProgress(book,manifest) {
    const state=await this.library.state(book.id);
    const {percent}=completion(courseTree(manifest.articles),state.course?.articles);
    // Directory updates are local; an older directory must not overwrite a peer's reading state.
    book.progress=Math.round(percent*100)/100;
    if (book.status==='已读完'&&percent<100) book.status='正在阅读';
    const cached=this.library.books.find(item=>item.id===book.id);
    if (cached) Object.assign(cached,{progress:book.progress,status:book.status});
  }

  async opened(book) {
    await syncLock('course-source:'+book.id,async()=>{
      const record=await this.record(book.id);
      if (!record?.unseen?.length) return;
      const next={...record,unseen:[]};
      await this.write(book.id,next);
      this.paint(book,next,'present');
    });
  }

  async relink(book, root, loadCopy, progress) {
    return syncLock('course-root:'+root,()=>syncLock('course-source:'+book.id,async()=>{
      if (await this.sameRoot(root,book.id)) throw Error('这个文件夹已关联到另一本藏书');
      const prior=await this.record(book.id);
      const local=prior?.manifest||await loadCopy().catch(error=>{if(book.localFile==='present')throw error;});
      const previous=local||await this.previousIndex(book);
      const scan=await this.scan(root,progress,previous);
      const matched=planUpdate(scan,previous);
      if (!matched.changes.some(item=>item.prior?.hash===item.hash)) throw Error('未找到与原课程内容一致的文章，请选择对应的课程文件夹');
      const manifest=await mappedManifest(scan,previous,book.id);
      const retained=prior?.retained||prior?.file||(!isMapping(book)&&local?book.file:undefined);
      const next={mode:'mapped',root,manifest,retained,unseen:[]};
      await this.publishIndex(book.id,manifest);
      await this.write(book.id,next);
      if (!isMapping(book)) {
        try { await this.library.update(book,{file:marker(book.id)}); }
        catch (error) {
          // The private record takes effect only for a published mapping or an existing local association.
          await this.write(book.id,prior||{mode:'copy',file:retained||book.file});
          throw error;
        }
      }
      this.paint(book,next,'present');
      return {retained:!!retained,missing:matched.counts.missing};
    }));
  }

  async copy(book, progress) {
    return syncLock('course-source:'+book.id,async()=>{
      const record=await this.record(book.id);
      if (record?.mode!=='mapped') throw Error('请先关联课程文件夹');
      const scan=await this.scan(record.root,undefined,record.manifest);
      if (scan.failures.length) throw Error('有文件正在下载或不可读取，请补齐后再复制');
      const plan=planUpdate(scan,record.manifest);
      const destination='source/converted-'+crypto.randomUUID();
      const stage=relative=>relative.replace(/^source\//,destination+'/');
      const writer={
        persistOwned:(file,id,relative)=>this.library.persistOwned(file,id,stage(relative)),
        persistPDF:(file,id,relative,hash,show)=>this.library.persistPDF(file,id,stage(relative),hash,show),
      };
      for (const collection of [scan.resources,plan.changes]) {
        for (const item of collection) {
          // Materialize one source only when the existing copy pipeline is about to write it.
          const file=item.file;
          Object.defineProperty(item,'copyFile',{value:()=>materialize(file)});
        }
      }
      try{
        const {manifest,failures}=await persistCourse(writer,scan,plan,record.manifest,book.id,progress);
        if (failures.length) throw Error(failures[0].error);
        const previous=new Map(record.manifest.articles.map(article=>[article.id,article]));
        const assetRoot=bookPaths(book.id).assets;
        for(const article of manifest.articles){
          const prior=previous.get(article.id);
          if(articleFormat(article)!=='PDF'||!prior||prior.hash!==article.hash)continue;
          const notes=mappedAnnotationAsset(book,prior);
          if(notes===article.file||!notes.startsWith(assetRoot))continue;
          const original=await workspaceFile('/data/'+decodeURIComponent(notes)+'.sya',this.signal);
          if(original)await writeWorkspaceFile('/data/'+decodeURIComponent(article.file)+'.sya',original,this.signal);
        }
        const file=await writer.persistOwned(new File([JSON.stringify(manifest)],'course.json'),book.id,'source/course.json');
        await this.publishIndex(book.id,manifest);
        await this.write(book.id,{mode:'copy',file,retained:record.retained});
      }catch(error){
        const actual=await workspaceJSON(privatePath(book.id),this.signal).catch(()=>null);
        if(actual?.mode==='mapped')await this.library.discardConvertedCopy(book.id,destination);
        throw error;
      }
      this.paint(book,{mode:'copy'},'present');
      return {missing:plan.counts.missing};
    });
  }

  async replaceCopyIndex(book,file){
    return syncLock('course-source:'+book.id,async()=>{
      const record=await this.record(book.id);
      if(record?.mode!=='copy')return false;
      await this.write(book.id,{...record,file});
      return true;
    });
  }
}
