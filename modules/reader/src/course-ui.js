import{el,button,field,modal,report}from'./dom.js';
import {courseNavigationMethods} from './course-navigation.js';
import {markUnread} from './reading-progress.js';
import {chooseImportFiles, courseFileSelection, showUnsupportedFiles} from './import-picker.js';
import{nodeID,safeAsset}from'./model.js';
import{scanFolder,planUpdate,persistCourse,courseTree,courseFormat,articleFormat,flatten,completion,ancestors,articleAssets,articleLinks,newArticleState,findTextRange,relativeTarget}from'./course.js';
import{pdfAssetName}from'./pdf.js';
import{popover}from'./controls.js';
import{importProgress,importResults}from'./pdf-ui.js';
import {courseDetails,courseDiscovery,courseFields,courseIdentity,storageChoice} from './course-form.js';
import {isMapping} from './mapped-courses.js';
import {materialize} from './folder-source.js';
import {mappedMethods} from './mapped-ui.js';
import {mappedPDFAsset} from './mapped-pdf.js';
const imageTypes={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',svg:'image/svg+xml',gif:'image/gif',webp:'image/webp',bmp:'image/bmp',avif:'image/avif'};
export const courseMethods={...courseNavigationMethods,...mappedMethods,
 pickCourse(book,anchor){
  if(book){
   if(this.library.mapped?.source&&(book.storageMode==='mapped'||isMapping(book)&&book.storageMode!=='copy'))return this.updateMapped(book);
   return chooseImportFiles(files=>this.importCourse(files,book),true);
  }
  if(!anchor)return;
  if(this.popover?.panel.isConnected&&!this.popover.panel.inert&&anchor.getAttribute('aria-expanded')==='true'){this.popover.close();return;}
  this.popover?.close();
  this.popover=popover(anchor,(panel,close)=>{
   for(const [label,choose] of [
    ['选择文件夹',()=>this.pickCourseFolder()],
    ['选择课程文件',()=>chooseImportFiles(files=>this.importCourse(courseFileSelection(files),undefined,this.defaultLists(),true))],
   ]){
    const item=button(label,()=>{close(true);return choose();});
    item.setAttribute('role','menuitem');
    panel.append(item);
   }
  },{label:'添加课程'});
 },
 async pickCourseFolder(){
  const source=this.library.mapped?.source;
  if(!source)return chooseImportFiles(files=>this.importCourse(files),true);
  const root=await source.pick();
  if(root)await this.importCourse([],undefined,this.defaultLists(),false,root);
 },
 async copiedCourseManifest(book){
  const file=await this.library.original(await this.library.openable(book)),manifest=JSON.parse(await file.text());
  if(manifest.version!==1||!Array.isArray(manifest.articles))throw Error('课程索引版本不支持');
  return manifest;
 },
 async courseManifest(book){
  const record=await this.library.mapped?.record(book.id);
  return record?.mode==='mapped'?record.manifest:this.copiedCourseManifest(book);
 },
 async importCourse(files,book,initialLists=this.defaultLists(),selectedFiles=false,root,reselected){
  if(!root&&!files.some(file=>file.webkitRelativePath&&/\.(md|pdf)$/i.test(file.name))){showUnsupportedFiles(files,true);return;}
  const busy=!reselected&&modal('正在识别课程',(body,footer)=>{
   const status=el('p','yr-scan-progress','正在读取目录…');
   status.setAttribute('role','status');
   body.append(status);
   footer.firstElementChild.disabled=true;
  });
  if(busy)busy.dataset.busy='true';
  let scan,old,duplicate;
  try{
   const progress=(done,total)=>{busy.querySelector('.yr-scan-progress').textContent=`正在识别 ${done} / ${total} 个文件`;};
   old=book?await this.copiedCourseManifest(book):undefined;
   scan=reselected?.scan||(root?await this.library.mapped.scan(root,progress):await scanFolder(files,progress,old));
   duplicate=!book&&(root&&await this.library.mapped.sameRoot(root)||this.library.books.find(item=>item.kind==='系列课程'&&item.fingerprint===scan.fingerprint));
  }finally{if(busy){busy.close();busy.remove();}}
  if(duplicate){
   return modal('课程已在书房',(body,footer,close)=>{
    body.append(el('p','',`《${duplicate.title}》已加入书库。`));
    footer.append(button(root?'关联此文件夹':'更新课程内容',async()=>{
     close();
     if(root)await this.linkMapped(duplicate,root);
     else await this.pickCourse(duplicate);
    }));
   });
  }
  const id=book?.id||nodeID(),choices={},initialPlan=book&&planUpdate(scan,old);
  return new Promise(resolve=>{
   const dialog=modal(book?'更新课程内容':'添加课程',(body,footer,close)=>{
    body.classList.add('yr-import-body','yr-course-form');
    const fields=courseFields(this,body,scan,book,initialLists,reselected);
    const discovery=courseDiscovery(scan,book);
    body.append(discovery);
    const storage=root&&storageChoice(reselected?.mode);
    if(storage)body.append(storage.group);
    const ambiguous=!book&&(scan.entries.length===1||selectedFiles&&scan.entries.every(entry=>entry.format==='PDF'));
    const {details:detection,type}=courseDetails(scan,book,ambiguous);
    if(root)type.value='course';
    if(!book||detection.children.length>1)body.append(detection);
    if(book){
     const c=initialPlan.counts;
     body.append(el('p','yr-update-summary',`新增 ${c.added} · 内容变更 ${c.changed} · 改名或移动 ${c.moved} · 未变化 ${c.unchanged} · 源文件缺失 ${c.missing}`));
     if(initialPlan.changes.some(change=>change.format==='PDF'&&change.change==='changed')){
      body.append(el('p','yr-muted','已修改的 PDF 将另存为新版本。原生标注和位置保留在旧版，可从课程目录打开旧版。'));
     }
     if(c.missing){
      const details=el('details');
      details.append(el('summary','',`保留 ${c.missing} 篇缺失文章与阅读记录`));
      for(const article of initialPlan.missing)details.append(el('p','yr-muted',article.path));
      body.append(details);
     }
     for(const change of initialPlan.uncertain){
      const candidates=initialPlan.missing.filter(article=>articleFormat(article)===articleFormat(change));
      if(!candidates.length)continue;
      const label=el('label','yr-field',change.path),select=el('select');
      select.setAttribute('aria-label','匹配 '+change.path);
      select.append(new Option('作为新文章',''));
      for(const article of candidates)select.append(new Option(article.path,article.id));
      select.onchange=()=>{choices[change.path]=select.value;};
      label.append(select);
      body.append(label);
     }
    }
    const status=el('p','yr-course-form-status');
    status.setAttribute('role','status');
    const error=el('p','yr-inline-error');
    error.setAttribute('role','alert');
    body.append(status,error);
    if(root){
     const reselect=button('重新选择文件夹',async()=>{
      const source=this.library.mapped.source,selected=await source.pick();
      if(!selected||selected===root||!dialog.open)return;
      dialog.dataset.busy='true';
      reselect.disabled=save.disabled=footer.firstElementChild.disabled=true;
      error.textContent='';
      status.textContent='正在识别新文件夹…';
      try{
       const replacement=await this.library.mapped.scan(selected);
       const initial=courseIdentity(scan),draft=fields.read();
       dialog.dataset.busy='false';
       close();
       await this.importCourse([],undefined,draft.lists,false,selected,{
        scan:replacement,mode:storage.value,cover:fields.cover,
        title:draft.title===initial.title?undefined:draft.title,
        author:draft.author===initial.author?undefined:draft.author,
       });
      }catch(failure){error.textContent=failure.message;}
      finally{dialog.dataset.busy='false';reselect.disabled=save.disabled=footer.firstElementChild.disabled=false;status.textContent='';}
     });
     reselect.classList.add('yr-course-source-change');
     discovery.append(reselect);
    }
    let directBook;
    const mode=()=>{
     const independent=!book&&type.value==='books';
     directBook=independent&&scan.entries.length===1;
     const hideFields=independent&&!directBook;
     fields.title.wrap.hidden=fields.author.wrap.hidden=fields.image.hidden=hideFields;
     fields.row.classList.toggle('yr-course-no-cover',hideFields);
     fields.title.wrap.firstChild.textContent=directBook?'书名':'课程名称';
     if(storage)storage.group.hidden=independent;
     status.textContent=hideFields?`将逐本导入 ${scan.entries.length} 份文件`:'';
    };
    const save=button(book?'确认更新':'加入书库',async()=>{
     if(dialog.dataset.busy==='true')return;
     dialog.dataset.busy='true';
     save.disabled=footer.firstElementChild.disabled=true;
     error.textContent='';
     status.textContent='正在加入书库…';
     for(const control of body.querySelectorAll('input,button,select'))control.disabled=true;
     const fieldsToSave=fields.read();
     try{
      if(!book&&type.value==='books'){
       if(directBook){
        const [entry]=scan.entries;
        const source=root?await materialize(entry.file):entry.file;
        const file=entry.format==='PDF'
         ?await this.library.persistPDF(source,id,'source/'+pdfAssetName(source.name),entry.hash,(phase,done,size)=>{status.textContent=importProgress(phase,done,size);})
         :await this.library.persist(source,id);
        const cover=fields.cover&&await this.library.persist(fields.cover,id,'cover');
        const assets=Object.fromEntries(await Promise.all(scan.resources.map(async resource=>{
         const link=entry.path.split('/').slice(0,-1);
         const target=resource.path.split('/');
         while(link.length&&link[0]===target[0]){link.shift();target.shift();}
         const href='../'.repeat(link.length)+target.join('/');
         return [href,await this.library.persistOwned(root?await materialize(resource.file):resource.file,id,'source/attachments/'+resource.path)];
        })));
        await this.library.saveState(id,{version:1,bookmarks:[],annotations:[],assets});
        await this.library.add({...fieldsToSave,id,file,cover,format:entry.format,kind:'普通书籍',status:'未开始',progress:0,lastRead:0,fingerprint:entry.hash});
       }else{
        const selection=[];
        for(const item of scan.entries)selection.push(root?await materialize(item.file):item.file);
        dialog.dataset.busy='false';
        close();
        await this.importFiles(selection,fieldsToSave.lists);
        return;
       }
      }else if(storage?.value==='mapped'){
       await this.library.mapped.add(root,scan,fieldsToSave,fields.cover);
      }else{
       const plan=planUpdate(scan,old,choices);
       if(root)for(const item of [...scan.resources,...plan.changes])item.copyFile=()=>materialize(item.file);
       const {manifest,written,failures}=await persistCourse(this.library,scan,plan,old,id,(index,total,path,phase,done,size)=>{
        status.textContent=`${index} / ${total} · ${path} · ${importProgress(phase,done,size)}`;
       });
       const file=await this.library.persist(new File([JSON.stringify(manifest)],'course.json'),id,'index-'+manifest.revision);
       await this.library.sync?.registerCourse(id,manifest);
       const patch={...fieldsToSave,file,format:courseFormat(manifest.articles),fingerprint:manifest.fingerprint};
       if(book&&await this.library.mapped?.replaceCopyIndex(book,file)){
        // Local copies can keep receiving updates while peers use their own paths.
        delete patch.file;
        delete patch.fingerprint;
       }
       if(fields.cover)patch.cover=await this.library.persist(fields.cover,id,'cover-'+crypto.randomUUID());
       if(book){
        const state=await this.library.state(id);
        state.course||={articles:{}};
        for(const change of plan.changes.filter(item=>item.change==='changed'&&articleFormat(item)==='MD')){
         const article=state.course.articles[change.id];
         if(!article)continue;
         article.history||=[];
         article.history.push({hash:change.prior.hash,at:Date.now(),location:article.location,bookmarks:structuredClone(article.bookmarks),annotations:structuredClone(article.annotations)});
         article.needsReanchor=true;
         article.previousHash=change.prior.hash;
        }
        await this.library.saveState(id,state);
        const progress=completion(courseTree(manifest.articles),state.course.articles).percent;
        await this.library.update(book,{...patch,progress,status:book.status==='已读完'&&progress<100?'正在阅读':book.status});
       }else{
        await this.library.saveState(id,{version:2,course:{articles:{}},bookmarks:[],annotations:[]});
        await this.library.add({...patch,id,kind:'系列课程',serial:'',status:'未开始',progress:0,lastRead:0});
       }
       this.lastCourseImport={...plan.counts,written,articles:manifest.articles.length};
       if(failures.length)queueMicrotask(()=>importResults(plan.changes.length-failures.length+scan.failures.length,failures));
      }
      dialog.dataset.busy='false';
      close();
      this.shelf();
      this.notify?.(book?'课程内容已更新':'已加入书库',2200);
     }catch(failure){
      if(!book&&(storage?.value!=='mapped'||type.value==='books'))await this.library.discardImport(id);
      error.textContent=failure.message;
     }finally{
      dialog.dataset.busy='false';
      save.disabled=footer.firstElementChild.disabled=false;
      for(const control of body.querySelectorAll('input,button,select'))control.disabled=false;
      mode();
     }
    });
    type.onchange=mode;
    mode();
    footer.append(save);
   });
   dialog.addEventListener('close',()=>resolve(),{once:true});
  });
 },
 async prepareCourse(book,articleID,pdfPath,continuing){
  const service=this.library.mapped;
  let record=await service?.record(book.id);
  if(record?.mode==='mapped'&&!continuing){
   await service.refresh(book);
   record=await service.record(book.id);
  }
  const mapping=record?.mode==='mapped'?record:undefined;
  const manifest=mapping?.manifest||await this.copiedCourseManifest(book);
  const envelope=await this.library.state(book.id);
  envelope.version=2;
  envelope.course||={articles:{}};
  const tree=courseTree(manifest.articles),order=flatten(tree);
  const wanted=manifest.articles.find(item=>item.id===(articleID||envelope.course.currentArticleId));
  const readable=item=>item&&!item.missing&&!item.pending;
  const article=(articleID||readable(wanted)?wanted:null)||order.map(item=>manifest.articles.find(a=>a.id===item.id)).find(readable);
  if(!article)throw Error('课程文件暂时不可用，请重新关联文件夹或检查下载状态');
  if(!pdfPath&&!readable(article)&&!safeAsset(article.file))throw Error('这篇文章目前缺少原文件，补齐后刷新即可恢复阅读');
  const state=envelope.course.articles[article.id]||newArticleState();
  if(state.revision&&state.revision!==article.hash&&state.location)state.needsReanchor=true;
  envelope.course.articles[article.id]=state;
  envelope.course.currentArticleId=article.id;
  envelope.course.currentModule=ancestors(article).at(-1)||'';
  if(!state.unread)state.lastRead=Date.now();
  if(this.expandedCourse!==book.id){this.expandedCourse=book.id;this.manualExpanded=new Set();this.manualCollapsed=new Set();}
  this.course={manifest,envelope,tree,order,article,mapping};
  const pdf=articleFormat(article)==='PDF';
  const links=articleLinks(manifest,article);
  if(mapping&&readable(article)){
   if(pdf&&!pdfPath)this.course.pdfPath=mappedPDFAsset(book,article);
   return {state,file:pdf?null:await service.source.original(mapping.root,article.path),links,assets:{
    async image(href){
     const path=relativeTarget(article.path,href);
     const mime=path&&imageTypes[path.split('.').at(-1).toLowerCase()];
     if(!mime||!Object.hasOwn(manifest.resources,path))return;
     const file=await service.source.original(mapping.root,path);
     if(file.size>25*1024*1024)return;
     return new Blob([await file.arrayBuffer()],{type:mime});
    },
    attachment(href){const path=relativeTarget(article.path,href);return path&&Object.hasOwn(manifest.resources,path)?path:undefined;},
   }};
  }
  return {state,file:pdf?null:await this.library.original(article),assets:articleAssets(manifest,article),links};
 },
 async downloadCourseAttachment(path){
  const course=this.course;
  if(!course?.mapping||!Object.hasOwn(course.manifest.resources,path))throw Error('此附件不在已关联的课程文件夹内');
  const file=await this.library.mapped.source.original(course.mapping.root,path);
  const url=URL.createObjectURL(await materialize(file));
  try{const link=el('a');link.href=url;link.download=file.name;link.click();}
  finally{setTimeout(()=>URL.revokeObjectURL(url),30000);}
 },
 async switchArticle(id){
  const book=this.current,article=this.course?.manifest.articles.find(a=>a.id===id);
  if(!book||!article)return;
  if(this.course.mapping&&(article.missing||article.pending)&&!safeAsset(article.file)){
   this.notify?.('这篇文章暂时不可用，补齐文件后刷新即可阅读',3500);
   return;
  }
  for(const path of ancestors(article))this.manualCollapsed.delete(path);
  await this.read(book,id);
 },
 courseArticleMenu(id,anchor){
  const course=this.course,book=this.current,article=course?.manifest.articles.find(a=>a.id===id);
  if(!article||!book)return;
  this.popover?.close();
  this.popover=popover(anchor,(panel,close)=>{
   const state=course.envelope.course.articles[id];
   const update=read=>async()=>{
    close();
    if(this.course===course)await this.setArticleRead(id,read);
   };
   if(!state?.completed)panel.append(button('标为已读',update(true)));
   if(state?.completed||!state?.unread&&(state?.lastRead||state?.location||state?.pdf))
    panel.append(button('标为未读',update(false)));
   const previous=articleFormat(article)==='PDF'&&article.revisions?.filter(r=>r.file!==article.file).at(-1);
   if(previous)panel.append(button('查看旧版 PDF',()=>{close();return this.read(book,id,previous.file);}));
  },{label:'课程文章操作'});
 },
 async toggleArticleComplete(id){
  return this.setArticleRead(id,!this.course.envelope.course.articles[id]?.completed);
 },
 async setArticleRead(id,read){
  const course=this.course,states=course.envelope.course.articles;
  const state=states[id]??=newArticleState();
  if(read){
   delete state.unread;
   state.completed=true;
  }else{
   markUnread(state);
   if(course.envelope.course.currentArticleId===id){
    delete course.envelope.course.currentArticleId;
    delete course.envelope.course.currentModule;
   }
  }
  this.lastMetadata=0;
  this.renderSidebar();
  await this.flush();
 },
 courseFooter(doc){if(!this.course)return;const end=doc.createElement('nav');end.className='reader-course-end';end.setAttribute('aria-label','文章导航');end.style.cssText='display:flex;flex-wrap:wrap;gap:1.5em;justify-content:space-between;margin:4em 0 2em;font-size:.86em';const {order,article}=this.course,i=order.findIndex(a=>a.id===article.id);const add=(label,fn)=>{const b=doc.createElement('button');b.textContent=label;b.style.cssText='font:inherit;color:inherit;background:transparent;border:0;cursor:pointer;padding:.4em';b.onclick=()=>Promise.resolve(fn()).catch(report);end.append(b);};if(i>0)add('← 上一篇',()=>this.switchArticle(order[i-1].id));add(this.state.completed?'标为未读':'标为已读',async()=>{await this.toggleArticleComplete(article.id);end.remove();this.courseFooter(doc);});if(i+1<order.length)add('下一篇 →',()=>this.switchArticle(order[i+1].id));doc.body.append(end);},
 async reanchorCourse(){if(!this.course)return;if(!this.state.needsReanchor){this.showAnchorNotice();return;}const{doc,index}=this.view.renderer.getContents()[0];const unresolved=[];const migrate=item=>{const text=item.anchorText||item.text,range=findTextRange(doc,text);if(!range){item.unresolved=true;unresolved.push(item);return;}item.previousCFI=item.cfi;item.cfi=this.view.getCFI(index,range);delete item.unresolved;};for(const item of[...this.state.bookmarks,...this.state.annotations])migrate(item);const old=this.state.location;if(old){const range=findTextRange(doc,old.text);if(range){this.state.location={...old,cfi:this.view.getCFI(index,range)};await this.view.goTo(this.state.location.cfi);}else{this.state.unresolvedLocation={...old};unresolved.push(old);}}
 this.state.needsReanchor=false;this.state.revision=this.course.article.hash;this.state.unresolvedCount=unresolved.length;await this.flush();this.showAnchorNotice();},
 showAnchorNotice(){if(this.state.unresolvedCount){const notice=el('div','yr-anchor-notice',`${this.state.unresolvedCount} 条位置记录需核对；原记录和旧版正文已保留。`);notice.append(button('查看旧版正文',async()=>{const rev=this.course.article.revisions?.at(-1);if(rev&&safeAsset(rev.file)){const file=await this.library.original(rev);const content=await file.text();modal('更新前的原文',(body)=>{const pre=el('pre','',content);pre.style.whiteSpace='pre-wrap';body.append(pre);});}}));this.root.insertBefore(notice,this.view);}},
 notes(){if(!this.course)return(this.state?.[this.navMode==='书签'?'bookmarks':'annotations']||[]).map(item=>({item,state:this.state}));const key=this.navMode==='书签'?'bookmarks':'annotations';return this.course.manifest.articles.flatMap(a=>(this.course.envelope.course.articles[a.id]?.[key]||[]).map(item=>({item,state:this.course.envelope.course.articles[a.id],article:a})));},
 async goNote(entry){if(entry.article&&entry.article.id!==this.course?.article.id){await this.switchArticle(entry.article.id);entry.item=[...this.state.bookmarks,...this.state.annotations].find(i=>i.id===entry.item.id)||entry.item;}if(entry.item.unresolved)throw Error('原文已变化，这条位置暂无法准确匹配。摘录原文仍保留，请核对旧版正文。');await this.view?.goTo(entry.item.cfi);}
};
