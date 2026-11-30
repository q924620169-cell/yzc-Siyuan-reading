import{el,button}from'./dom.js';import{safeAsset}from'./model.js';
function makeCard(ui,book){const entry={book},card=entry.node=el('article','yr-book');card.dataset.book=book.id;const cover=entry.cover=button('阅读 '+book.title,()=>ui.read(entry.book));cover.className='yr-cover';cover.replaceChildren();const title=entry.title=button(book.title,()=>ui.read(entry.book));title.className='yr-book-title';entry.titleText=el('span','yr-book-title-text');title.replaceChildren(entry.titleText);entry.author=el('span','yr-author-name');entry.percent=el('span','yr-book-percent');entry.meta=el('div','yr-author');entry.meta.append(entry.author,entry.percent);const bar=el('div','yr-book-progress');entry.fill=el('i');bar.append(entry.fill);const more=button('更多 '+book.title,()=>ui.bookMenu(entry.book,more),'iconMore');more.classList.add('yr-book-menu');entry.more=more;
 const link=entry.link=button('本机缺少文件，点击重新关联',()=>ui.relinkBook(entry.book),'iconLink');
 link.classList.add('yr-relink');link.hidden=true;
 entry.badge=el('span','yr-course-new');
 entry.badge.hidden=true;
 card.append(cover,title,entry.meta,bar,more,link,entry.badge);card.oncontextmenu=e=>{e.preventDefault();ui.bookMenu(entry.book,more);};return entry;}
function updateCard(entry,book){
 entry.book=book;
 const signature=JSON.stringify([book.title,book.author,book.kind,book.format,book.cover,book.fingerprint,book.progress]);
 if(entry.signature!==signature){
  entry.signature=signature;
  const cover=entry.cover;
  entry.titleText.textContent=book.title;
  entry.author.textContent=(book.author||'作者未填写')+(book.kind==='系列课程'?' · 课程':'');
  for(const [node,label] of [[cover,'阅读 '+book.title],[entry.title,book.title],[entry.more,'更多 '+book.title]]){
   node.title=label;node.setAttribute('aria-label',label);
  }
  const progress=Math.min(100,Math.max(0,Number(book.progress)||0));
  entry.percent.textContent=Math.round(progress)+'%';
  entry.fill.style.transform=`scaleX(${progress/100})`;
  paintCover(entry,book);
 }
 paintLocalStatus(entry);
}
export function paintLocalStatus(entry){
 const count=Number(entry.book.newArticles)||0;
 if(entry.badge&&entry.updateCount!==count){
  entry.updateCount=count;
  entry.badge.hidden=!count;
  entry.badge.textContent='+'+count;
  entry.badge.setAttribute('aria-label',`新增 ${count} 篇内容`);
 }
 const missing=['missing','unavailable'].includes(entry.book.localFile);
 if(entry.missing===missing)return;
 entry.missing=missing;
 entry.cover.classList.toggle('yr-local-missing',missing);
 entry.link.hidden=!missing;
}
export function paintCover(entry,book,path=safeAsset(book.cover)?'/'+book.cover:''){
 const cover=entry.cover;
 entry.artBook=book;
 const fallback=JSON.stringify([book.title,book.author,book.format,book.fingerprint]);if(entry.coverPath===path&&entry.fallback===fallback)return;entry.fallback=fallback;
 if(path){if(!entry.image){entry.image=el('img');entry.image.loading='lazy';entry.image.decoding='async';entry.image.addEventListener('error',()=>{if(entry.image)paintCover(entry,entry.artBook,'');});cover.classList.remove('yr-text-cover');cover.replaceChildren(entry.image);}entry.image.alt=book.title;if(entry.coverPath!==path)entry.image.src=path;
 }else{entry.image=undefined;cover.classList.add('yr-text-cover');cover.dataset.color=String(parseInt(book.fingerprint?.slice(0,4)||'0',16)%5);cover.replaceChildren(el('span','yr-cover-format',book.format),el('span','yr-cover-title',book.title),el('span','yr-cover-author',book.author||''));}entry.coverPath=path;
}
/** Filtering only hides unmatched nodes. Kept covers never leave the grid or get a new src. */
export function reconcileCards(ui,sorted,visible){
 ui.bookCards??=new Map();
 const existing=new Set(sorted.map(b=>b.id));
 for(const [id,entry] of ui.bookCards)if(!existing.has(id)){entry.node.remove();ui.bookCards.delete(id);}
 let position=ui.shelfGrid.firstElementChild;
 for(const book of sorted){
  let entry=ui.bookCards.get(book.id);
  if(!entry){entry=makeCard(ui,book);ui.bookCards.set(book.id,entry);}
  updateCard(entry,book);
  const hidden=!visible.has(book.id);
  if(entry.node.hidden!==hidden)entry.node.hidden=hidden;
  if(position===entry.node)position=position.nextElementSibling;
  else ui.shelfGrid.insertBefore(entry.node,position);
 }
}
