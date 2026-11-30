import {button, el, field} from './dom.js';
import {describeImportFiles} from './import-picker.js';
import {courseTree, moduleCount} from './course.js';
import {courseFormat} from './course.js';
import {paintCover} from './shelf-cards.js';
import {toggleBranch} from './tree-motion.js';

export function courseIdentity(scan) {
 const match=scan.root.match(/^(.{1,40}?)\s*[·・]\s*《(.+)》$/u);
 if(match)return {title:match[2].trim(),author:match[1].trim()};
 const authors=new Set(scan.entries.map(entry=>entry.author).filter(Boolean));
 return {title:scan.root==='未命名课程'&&scan.entries.length===1?scan.entries[0].title:scan.root,author:authors.size===1?[...authors][0]:''};
}

export function courseDiscovery(scan,book) {
 const tree=courseTree(scan.entries.map((entry,index)=>({...entry,id:String(index),title:entry.path.split('/').at(-1)})));
 const source=el('section','yr-course-source');
 const row=el('div','yr-course-source-row');
 const file=el('div','yr-course-source-text');
 const pdf=scan.entries.filter(entry=>entry.format==='PDF').length,md=scan.entries.length-pdf,modules=moduleCount(tree);
 const counts=[pdf&&`${pdf} 篇 PDF`,md&&`${md} 篇 Markdown`,modules&&`${modules} 个模块`,scan.resources.length&&`${scan.resources.length} 个图片及附件`];
 const name=scan.root==='未命名课程'?(scan.entries.length===1?scan.entries[0].path:`已选 ${scan.entries.length} 份课程文件`):scan.root;
 file.append(el('strong','',name),el('p','yr-muted',counts.filter(Boolean).join(' · ')));
 const preview=el('details','yr-course-preview-disclosure');
 const summary=el('summary','yr-button','预览');
 summary.setAttribute('aria-expanded','false');
 const panel=el('div','yr-course-children yr-course-preview');
 panel.hidden=panel.inert=true;
 const render=(node,parent)=>{
  for(const item of node.children){
   if(item.type==='article'){parent.append(el('div','yr-preview-article',item.title));continue;}
   const module=el('details');
   module.open=true;
   module.append(el('summary','',item.title));
   render(item,module);
   parent.append(module);
  }
 };
 summary.onclick=event=>{
  event.preventDefault();
  const opening=summary.getAttribute('aria-expanded')!=='true';
  if(opening&&!panel.childNodes.length)render(tree,panel);
  summary.textContent=opening?'收起预览':'预览';
  toggleBranch(preview,opening,source.closest('.yr-dialog-body')||source);
 };
 preview.append(summary,panel);
 row.append(file,preview);
 source.append(row);
 if(book)source.classList.add('yr-course-update-source');
 return source;
}

export function courseFields(ui,body,scan,book,initialLists,draft) {
 const metadata=courseIdentity(scan);
 const row=el('section','yr-course-basics');
 const form=el('div','yr-course-fields');
 const title=field('课程名称',draft?.title??book?.title??metadata.title);
 const author=field('作者',draft?.author??book?.author??metadata.author);
 const image=el('div','yr-course-cover-column');
 const entry={cover:el('div','yr-cover yr-cover-edit-preview')};
 const picker=el('input');
 picker.type='file';
 picker.accept='image/png,image/jpeg,image/webp';
 picker.hidden=true;
 const change=button('更换封面',()=>picker.click());
 const error=el('p','yr-inline-error');
 error.setAttribute('role','alert');
 let cover=draft?.cover,url=cover?URL.createObjectURL(cover):undefined,generation=0;
 const read=()=>({title:title.input.value.trim()||metadata.title,author:author.input.value.trim(),lists:lists()});
 const render=()=>paintCover(entry,{...book,...read(),format:courseFormat(scan.entries),fingerprint:scan.fingerprint},url||(book?.cover?'/'+book.cover:''));
 picker.onchange=async()=>{
  const file=picker.files[0];
  picker.value='';
  if(!file)return;
  const request=++generation,candidate=URL.createObjectURL(file);
  let retained=false;
  try{
   if(!picker.accept.split(',').includes(file.type))throw Error('请选择 PNG、JPEG 或 WebP 图片');
   const probe=new Image();
   probe.src=candidate;
   await probe.decode();
   if(request!==generation)return;
   if(url)URL.revokeObjectURL(url);
   cover=file;url=candidate;retained=true;error.textContent='';
   render();
  }catch(failure){if(request===generation)error.textContent=failure instanceof DOMException?'无法打开图片，请换一张':failure.message;}
  finally{if(!retained)URL.revokeObjectURL(candidate);}
 };
 body.closest('dialog').addEventListener('close',()=>{generation++;if(url)URL.revokeObjectURL(url);},{once:true});
 title.input.oninput=author.input.oninput=render;
 image.append(entry.cover,change,picker,error);
 form.append(title.wrap,author.wrap);
 const lists=ui.listChecks(form,book?.lists||initialLists);
 row.append(image,form);
 body.append(row);
 render();
 return {read,title,author,image,row,get cover(){return cover;}};
}

export function storageChoice(initial='mapped') {
 const group=el('fieldset','yr-course-storage');
 group.append(el('legend','','存储方式'));
 const options=el('div','yr-course-segments');
 const description=el('p','yr-muted');
 let value=initial;
 for(const [mode,label,note] of [
  ['mapped','映射文件夹','直接读取原文件，不复制正文和附件，打开书房时自动检查更新。'],
  ['copy','复制到书房','创建独立的本地副本，原文件移动后仍可阅读。'],
 ]){
  const item=el('label'),input=el('input');
  input.type='radio';input.name='yr-course-storage';input.value=mode;input.checked=mode===value;
  input.onchange=()=>{value=mode;description.textContent=note;};
  if(input.checked)description.textContent=note;
  item.append(input,el('span','',label));options.append(item);
 }
 group.append(options,description);
 return {group,get value(){return value;}};
}

export function courseDetails(scan, book, ambiguous) {
 const details=el('details','yr-course-detection');
 details.open=ambiguous;
 details.append(el('summary','','识别详情'));
 const type=el('select');
 if(!book){
  type.append(new Option('作为系列课程','course'),new Option('作为独立书籍','books'));
  if(scan.entries.length===1&&scan.entries[0].format==='PDF')type.value='books';
  const label=el('label','yr-field','内容类型');
  label.append(type);details.append(label);
 }
 for(const [items,label] of [
  [scan.resources.map(resource=>resource.path),'图片及附件'],
  [scan.skipped,'不支持或未引用的文件'],
  [scan.duplicates,'重名的文件'],
  [scan.failures.map(file=>file.path+'：'+file.error),'等待下载或无法识别的内容'],
 ]){
  if(!items.length)continue;
  const group=el('details','yr-import-skipped');
  group.append(el('summary','',`${items.length} 个${label}`),describeImportFiles(items));
  details.append(group);
 }
 return {details,type};
}
