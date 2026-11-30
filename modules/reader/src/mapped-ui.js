import {button, confirm, el, modal} from './dom.js';
import {bookPaths} from './model.js';
import {isMapping} from './mapped-courses.js';
import {importProgress} from './pdf-ui.js';

const mapped = book => book.storageMode==='mapped'||isMapping(book)&&book.storageMode!=='copy';

export const mappedMethods = {
 async refreshMapped(manual = false) {
  const service=this.library.mapped;
  if(!service?.source)return;
  if(this.mappedRefresh){if(manual)this.mappedRefresh.manual=true;return this.mappedRefresh.job;}
  const run={manual};
  this.mappedRefresh=run;
  run.job=(async()=>{
   const changes=[],failures=[];
   let pending=0,missing=0,position=0;
   const books=this.library.books.filter(book=>book.kind==='系列课程');
   await Promise.all(Array.from({length:Math.min(3,books.length)},async()=>{
    while(position<books.length){
     const book=books[position++];
     try{
      const result=await service.refresh(book);
      if(result.added)changes.push({book,count:result.added});
      if(result.unavailable&&(run.manual||result.changed))failures.push(book.title);
      pending+=result.pending||0;
      missing+=result.missing||0;
     }catch{failures.push(book.title);}
    }
   }));
   if(!this.current&&!this.database&&this.shelfArea?.isConnected)this.renderBooks();
   if(this.disposed||this.entryPending)return;
   const total=changes.reduce((sum,result)=>sum+result.count,0);
   const message=total?(changes.length===1?`${changes[0].book.title}新增 ${total} 篇内容`:`${changes.length} 门课程新增 ${total} 篇内容`):'';
   const error=failures.length?`${failures.length===1?'《'+failures[0]+'》':failures.length+' 门课程'}暂时无法访问原文件夹。请检查磁盘连接，或点击封面的链接图标重新关联。`:'';
   const waiting=run.manual&&pending?`${pending} 篇文件尚未就绪，下次刷新会重试。`:'';
   const absent=run.manual&&missing?`${missing} 篇原文件缺失，补齐后可继续阅读。`:'';
   const feedback=[message,error,waiting,absent].filter(Boolean).join(' ');
   if(feedback)this.notify?.(feedback,failures.length?5200:3000);
   else if(run.manual)this.notify?.('已是最新内容',2200);
  })().finally(()=>{if(this.mappedRefresh===run)this.mappedRefresh=undefined;});
  return run.job;
 },

 async updateMapped(book) {
  const service=this.library.mapped;
  if(!(await service.record(book.id))?.root)return this.linkMapped(book);
  const result=await service.refresh(book);
  if(!this.current&&!this.database&&this.shelfArea?.isConnected)this.renderBooks();
  if(result.unavailable){this.notify?.('暂时无法访问原文件夹。请检查磁盘连接，或重新关联文件夹。',5000);return;}
  const feedback=[
   result.added&&`${book.title}新增 ${result.added} 篇内容`,
   result.pending&&`${result.pending} 篇文件尚未就绪，下次刷新会重试`,
   result.missing&&`${result.missing} 篇原文件缺失，阅读记录仍保留`,
  ].filter(Boolean).join('。')||'已是最新内容';
  this.notify?.(feedback,3000);
 },

 async linkMapped(book, selected) {
  const service=this.library.mapped;
  if(!service?.source)throw Error('请在本机思源桌面版重新关联课程文件夹');
  const root=selected||await service.source.pick();
  if(!root)return false;
  const converting=!mapped(book);
  const job=modal(converting?'转换为文件夹映射':'重新关联文件夹',(body,footer)=>{
   const status=el('p','yr-course-form-status','正在核对课程内容与阅读记录…');
   status.setAttribute('role','status');
   body.append(status);
   footer.firstElementChild.disabled=true;
  });
  job.dataset.busy='true';
  try{
   const result=await service.relink(book,root,()=>this.copiedCourseManifest(book),(done,total)=>{
    job.querySelector('[role="status"]').textContent=`正在核对 ${done} / ${total} 个文件…`;
   });
   this.paintFileAvailability();
   if(!this.current&&!this.database&&this.shelfArea?.isConnected)this.renderBooks();
   this.notify?.(result.missing?`已关联文件夹，${result.missing} 篇未匹配文章的阅读记录仍保留`:converting?'已转换为文件夹映射':'已关联文件夹',3500);
   return true;
  }finally{job.close();job.remove();}
 },

 async manageCourseFiles(book) {
  const service=this.library.mapped;
  const record=await service?.record(book.id);
  const mapping=mapped(book)||record?.mode==='mapped';
  const available=await this.library.sync?.checkOne(book).catch(()=>null)==='present';
  const disk=service?.source;
  const data=globalThis.window?.siyuan?.config?.system?.workspaceDir;
  const storage=disk&&data&&disk.storagePath(data,bookPaths(book.id).assets);
  let retainedBytes;
  if(record?.retained&&storage){
   try{
    const {files}=await disk.scan(await disk.authorize(storage));
    const bytes=files.reduce((sum,file)=>sum+file.size,0);
    retainedBytes=bytes>=1024*1024?`${(bytes/(1024*1024)).toFixed(1)} MiB`:`${Math.ceil(bytes/1024)} KiB`;
   }catch{}
  }
  return modal('文件管理',(body,footer,close)=>{
   const details=el('dl','yr-course-file-info');
   for(const [label,value] of [
    ['存储方式',mapping?'映射文件夹':'复制到书房'],
    ['文件来源',mapping?record?.root||'尚未关联本机文件夹':storage||'书房本地存储'],
    ['可用状态',available?'可以阅读':book.localFile==='unavailable'?'暂时无法访问，检查权限或磁盘连接':'本机缺少文件'],
   ])details.append(el('dt','',label),el('dd','',value));
   body.append(details);
   if(record?.retained)body.append(el('p','yr-muted',retainedBytes?`本机保留 ${retainedBytes} 的藏书文件，用于打开旧文章和 PDF 标注。`:'本机保留了此前的副本，用于打开旧文章和 PDF 标注。'));
   const status=el('p','yr-course-form-status');
   status.setAttribute('role','status');
   const error=el('p','yr-inline-error');
   error.setAttribute('role','alert');
   const controls=el('div','yr-course-file-actions');
   const open=target=>async()=>{
    const result=await disk.shell.openPath(target);
    if(result)throw Error('无法打开文件夹，请检查它是否仍然可用');
   };
   if(disk&&mapping){
    if(available&&record?.root&&disk.shell)controls.append(button('打开所在文件夹',open(record.root)));
    controls.append(button(record?.root?'更换关联文件夹':'关联文件夹',async()=>{if(await this.linkMapped(book))close();}));
    if(available&&record?.root)controls.append(button('转换为复制存储',async()=>{
     if(!await confirm('转换为复制存储？','书房会创建并校验本地副本。转换完成后，课程仍可使用原有的阅读记录。'))return;
     const dialog=body.closest('dialog');
     dialog.dataset.busy='true';
     controls.inert=true;
     footer.firstElementChild.disabled=true;
     error.textContent='';
     status.textContent='正在校对原文件…';
     try{
      const result=await service.copy(book,(current,total,path,phase,done,size)=>{
       status.textContent=`${current} / ${total} · ${path} · ${importProgress(phase,done,size)}`;
      });
      dialog.dataset.busy='false';
      close();
      this.notify?.(result.missing?`已转换为复制存储，${result.missing} 篇缺失文章仍保有阅读记录`:'已转换为复制存储',3500);
      this.paintFileAvailability();
     }catch(failure){status.textContent='';error.textContent=failure.message;}
     finally{dialog.dataset.busy='false';controls.inert=false;footer.firstElementChild.disabled=false;}
    }));
   }else if(disk){
    if(available&&storage&&disk.shell)controls.append(button('打开本地存储位置',open(storage)));
    controls.append(button('转换为文件夹映射',async()=>{if(await this.linkMapped(book))close();}));
   }
   body.append(controls,status,error);
   footer.firstElementChild.textContent='完成';
   footer.firstElementChild.setAttribute('aria-label','完成');
  });
 },
};
