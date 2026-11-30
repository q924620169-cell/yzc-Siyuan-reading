// Course indexes contain metadata only. Original bytes and old revisions are immutable assets.
import {nodeID,decodeText,stableHash} from './model.js';
import {inspectPDF,pdfAssetName,pdfStamp,pdfFingerprint} from './pdf.js';
import MarkdownIt from 'markdown-it';
const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'variant'});
const markdown=new MarkdownIt({html:true});
export const naturalCompare=(a,b)=>collator.compare(a,b)||(a<b?-1:a>b?1:0);
export function normalizePath(path){const out=[];for(const part of path.replaceAll('\\','/').split('/')){if(!part||part==='.')continue;if(part==='..'){if(!out.length)return null;out.pop();}else out.push(part);}return out.join('/');}
export function relativeTarget(article,href){try{const target=decodeURIComponent(href.split(/[?#]/)[0]);if(!target||/^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(target))return null;return normalizePath(article.split('/').slice(0,-1).concat(target).join('/'));}catch{return null;}}
export async function digest(file){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()))].map(v=>v.toString(16).padStart(2,'0')).join('');}
const stampOf=file=>({size:file.size,modified:file.lastModified});
const sameStamp=(file,stamp)=>stamp&&file.size===stamp.size&&file.lastModified===stamp.modified;
function references(text,path){
 const targets=new Set();
 const add=href=>{const target=relativeTarget(path,href);if(target)targets.add(target);};
 const visit=tokens=>{for(const token of tokens){
  if(token.type==='image')add(token.attrGet('src'));
  if(token.type==='link_open')add(token.attrGet('href'));
  if(token.type==='html_inline'||token.type==='html_block')for(const match of token.content.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi))add(match[1]);
  if(token.children)visit(token.children);
 }};
 visit(markdown.parse(text,{}));
 return [...targets];
}
export const articleFormat = article => article.format || 'MD';
const folderFingerprint = (entries,resources) => digest(new Blob([entries.concat(resources).map(e=>e.path+'\0'+e.hash).join('\n')]));
export function courseFormat(articles){
 const formats=new Set(articles.map(articleFormat));
 return formats.size>1?'混合格式':formats.values().next().value||'MD';
}
export async function scanFolder(files,progress=()=>{},old,{root:emptyRoot,metadataOnly=false,allowEmpty=false}={}){
 const source=[...files].filter(f=>f.webkitRelativePath),root=source[0]?.webkitRelativePath.split('/')[0]||emptyRoot;if(!root)throw Error('请选择完整的课程文件夹');
 const entries=[],resources=[],skipped=[],failures=[],duplicates=[],other=new Map(),seen=new Set();
 const hasMarkdown=source.some(file=>/\.md$/i.test(file.name));
 const previous=new Map(old?.articles.map(a=>[a.path,a]));
 for(const [index,file] of source.entries()){
  const path=normalizePath(file.webkitRelativePath.split('/').slice(1).join('/'));
  if(!path)throw Error('课程路径无效');
  if(seen.has(path)){duplicates.push(path);continue;}
  seen.add(path);
  const ext=path.split('.').pop().toLowerCase();
  const title=path.split('/').pop().replace(/\.[^.]+$/,'');
  if(ext==='md'||ext==='pdf'){
   const format=ext.toUpperCase(),prior=previous.get(path);
   try{
    if(metadataOnly&&prior?.format===format&&sameStamp(file,prior.stamp)&&(format==='PDF'||prior.references)){
     const {hash,stamp,references:links,author}=prior;
     entries.push({path,hash,title,file,format,stamp,references:links,author});
    }else if(format==='MD'){
     if(!file.size||file.size>20*1024*1024)throw Error(!file.size?'文件为空，可能尚未下载完成':'单篇课程文章超过 20 MB');
     const bytes=await file.arrayBuffer();
     entries.push({path,hash:await digest(new Blob([bytes])),title,file,format,stamp:stampOf(file),references:references(decodeText(bytes),path)});
    }else{
     const info=await inspectPDF(file),stamp=await pdfStamp(file);
     const reusable=prior?.format==='PDF'&&sameStamp(file,prior.stamp)&&prior.stamp.sample===stamp.sample;
     const hash=reusable?prior.hash:await pdfFingerprint(file);
     entries.push({path,hash,title,file,format,stamp,author:info.author});
    }
   }catch(error){
    if(error.code&&!['EAGAIN','ENOENT','ENOTDIR'].includes(error.code))throw error;
    failures.push({path,error:error.message});
   }
  }else other.set(path,file);
  progress(index+1,source.length);
 }
 const wanted=new Set(entries.flatMap(entry=>entry.references||[]));
 for(const failure of failures)for(const resource of previous.get(failure.path)?.references||[])wanted.add(resource);
 for(const [path,file] of other){
  if(!wanted.has(path)&&!(hasMarkdown&&/\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(path))){skipped.push(path);continue;}
  const prior=old?.resources?.[path],stamp=stampOf(file);
  const hash=metadataOnly&&sameStamp(file,prior?.stamp)?prior.hash:await (file.size>20*1024*1024?pdfFingerprint(file):digest(file));
  resources.push({path,hash,file,stamp});
 }
 if(!entries.length&&!allowEmpty)throw Error(failures.length?failures.map(f=>f.path+'：'+f.error).join('\n'):'文件夹内没有 Markdown 或 PDF 文章');
 entries.sort((a,b)=>naturalCompare(a.path,b.path));resources.sort((a,b)=>naturalCompare(a.path,b.path));
 return{root,entries,resources,skipped,failures,duplicates,fingerprint:await folderFingerprint(entries,resources)};
}
export function planUpdate(scan,old={articles:[]},choices={}){
 const used=new Set(),assigned=new Map(),previous=old.articles||[],byPath=new Map(previous.map(a=>[a.path,a]));
 const claim=(entry,article)=>{if(article&&!used.has(article.id)){used.add(article.id);assigned.set(entry.path,article);return true;}return false;};
 for(const e of scan.entries){const prior=byPath.get(e.path);if(prior?.hash===e.hash)claim(e,prior);}
 const byHash=new Map(),newCounts=new Map();
 for(const article of previous)if(!used.has(article.id)){const matches=byHash.get(article.hash)||[];matches.push(article);byHash.set(article.hash,matches);}
 for(const entry of scan.entries)if(!assigned.has(entry.path))newCounts.set(entry.hash,(newCounts.get(entry.hash)||0)+1);
 for(const e of scan.entries)if(!assigned.has(e.path)&&newCounts.get(e.hash)===1&&byHash.get(e.hash)?.length===1)claim(e,byHash.get(e.hash)[0]);
 for(const e of scan.entries)if(!assigned.has(e.path)&&articleFormat(byPath.get(e.path)||{})===articleFormat(e))claim(e,byPath.get(e.path));
 for(const e of scan.entries.filter(e=>!assigned.has(e.path))){if(choices[e.path]){const a=previous.find(a=>a.id===choices[e.path]&&articleFormat(a)===articleFormat(e));if(!claim(e,a))throw Error('每篇旧文章只能匹配一篇相同格式的新文件');}}
 const changes=scan.entries.map(e=>{const prior=assigned.get(e.path);return{...e,id:prior?.id||nodeID(),prior,change:!prior?'added':prior.hash!==e.hash?'changed':prior.path!==e.path?'moved':'unchanged'};});
 const missing=previous.filter(a=>!used.has(a.id));return{changes,missing,uncertain:changes.filter(c=>c.change==='added'&&missing.length),counts:{added:changes.filter(c=>c.change==='added').length,changed:changes.filter(c=>c.change==='changed').length,moved:changes.filter(c=>c.change==='moved').length,unchanged:changes.filter(c=>c.change==='unchanged').length,missing:missing.length}};
}
export function courseTree(articles){const root={id:'root',title:'课程',children:[]};for(const a of articles){const parts=a.path.split('/');let parent=root,path='';for(const name of parts.slice(0,-1)){path+=(path?'/':'')+name;let node=parent.children.find(n=>n.type==='module'&&n.path===path);if(!node){node={id:'m-'+stableHash(path),type:'module',path,title:name,children:[]};parent.children.push(node);}parent=node;}parent.children.push({id:a.id,type:'article',title:a.title,path:a.path,format:articleFormat(a),missing:!!a.missing});}const sort=n=>{n.children?.sort((a,b)=>naturalCompare(a.title,b.title));n.children?.forEach(sort);};sort(root);return root;}
export function flatten(node){return node.type==='article'?[node]:node.children.flatMap(flatten);}
export function moduleCount(tree){return(tree.type==='module'?1:0)+(tree.children||[]).reduce((s,n)=>s+moduleCount(n),0);}
export function completion(tree,states={}){const articles=flatten(tree);const done=articles.filter(a=>states[a.id]?.completed).length;return{done,total:articles.length,percent:articles.length?done/articles.length*100:0};}
export function ancestors(article){const parts=article.path.split('/').slice(0,-1);return parts.map((_,i)=>parts.slice(0,i+1).join('/'));}
export function articleAssets(manifest,article){return new Proxy({}, {get:(_,href)=>typeof href==='string'?manifest.resources?.[relativeTarget(article.path,href)]?.file:undefined});}
export function articleLinks(manifest,article){return new Proxy({}, {get:(_,href)=>manifest.articles.find(a=>a.path===relativeTarget(article.path,String(href)))?.id});}
export function newArticleState(){return{version:1,bookmarks:[],annotations:[],completed:false};}
// Exact, unique text anchors are safe to relocate. Ambiguous matches are kept for manual review.
export function findTextRange(doc,text){if(!text?.trim())return null;const walker=doc.createTreeWalker(doc.body,4),nodes=[];let n,all='';while(n=walker.nextNode()){nodes.push({node:n,start:all.length});all+=n.textContent;}const start=all.indexOf(text);if(start<0||all.indexOf(text,start+1)>=0)return null;const end=start+text.length,a=nodes.find(n=>n.start+n.node.length>start),b=nodes.find(n=>n.start+n.node.length>=end);if(!a||!b)return null;const range=doc.createRange();range.setStart(a.node,start-a.start);range.setEnd(b.node,end-b.start);return range;}
export async function persistCourse(library,scan,plan,old,id,progress=()=>{}){
 const resources={...(old?.resources||{})},articles=[],failures=[...(scan.failures||[])];
 let written=0;
 for(const r of scan.resources){
  if(resources[r.path]?.file&&resources[r.path].hash===r.hash)continue;
  resources[r.path]={hash:r.hash,stamp:r.stamp,file:await library.persistOwned(r.copyFile?await r.copyFile():r.file,id,(resources[r.path]?'source/revisions/'+r.hash+'/':'source/course/')+r.path)};
  written++;
 }
 for(const [index,c] of plan.changes.entries()){
  const format=articleFormat(c),revisions=[...(c.prior?.revisions||[])];
  const show=(phase,done,total)=>progress(index+1,plan.changes.length,c.path,phase,done,total);
  show('正在处理');
  let file=c.prior?.hash===c.hash?c.prior.file:undefined;
  try{
   if(!file){
    const priorVersion=format==='PDF'&&revisions.find(r=>r.hash===c.hash);
    file=priorVersion?.file||(format==='PDF'
     ? await library.persistPDF(c.copyFile?await c.copyFile():c.file,id,'source/course/'+c.id+'/'+c.hash+'/'+pdfAssetName(c.file.name),c.hash,show)
     : await library.persistOwned(c.copyFile?await c.copyFile():c.file,id,(c.prior?'source/revisions/'+c.hash+'/':'source/course/')+c.path));
    if(!priorVersion)written++;
   }
  }catch(error){
   if(format!=='PDF')throw error;
   failures.push({path:c.path,error:error.message});
   if(c.prior)articles.push(c.prior);
   continue;
  }
  if(c.prior?.file&&c.prior.hash!==c.hash&&!revisions.some(r=>r.hash===c.prior.hash))revisions.push({hash:c.prior.hash,file:c.prior.file,at:Date.now()});
  articles.push({id:c.id,path:c.path,title:c.title,format,hash:c.hash,file,revisions,missing:false,stamp:c.stamp,references:c.references,author:c.author});
 }
 for(const a of plan.missing)articles.push({...a,format:articleFormat(a),missing:true});
 if(!articles.length)throw Error(failures.map(f=>f.path+'：'+f.error).join('\n'));
 articles.sort((a,b)=>naturalCompare(a.path,b.path));
 const fingerprint=failures.length?await folderFingerprint(articles.filter(a=>!a.missing),scan.resources):scan.fingerprint;
 const manifest={version:1,id,root:scan.root,revision:Date.now(),fingerprint,articles,resources};
 return{manifest,written,failures};
}
