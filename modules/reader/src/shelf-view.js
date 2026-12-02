import{el,button}from'./dom.js';import{compareBooks}from'./shelf-order.js';import{reconcileCards,paintLocalStatus}from'./shelf-cards.js';
import {revealContent,spinRefresh} from '../../../shared/motion.js';
export const shelfViewMethods={
 firstShelf(){return this.shortcuts?.first()||'all';},
 async openShelfLanding(){
  this.useShelfLanding=this.entryPending;
  this.filter=this.firstShelf();
  this.query='';
  this.popover?.close();
  if(this.searchOpen)this.toggleShelfSearch(false);
  if(this.current||this.readingTransition){await this.back();return;}
  if(this.database){this.database.destroy();this.database=undefined;}
  this.shelf();
 },
 paintFileAvailability(){
  if(this.current||this.database)return;
  const books=new Map(this.library.books.map(book=>[book.id,book]));
  for(const [id,entry] of this.bookCards||[]){
   if(books.has(id)){Object.assign(entry.book,{localFile:books.get(id).localFile,storageMode:books.get(id).storageMode,newArticles:books.get(id).newArticles});paintLocalStatus(entry);}
  }
  for(const cover of this.sidebar.querySelectorAll('[data-preview-book]'))
   cover.classList.toggle('yr-local-missing',books.get(cover.dataset.previewBook)?.localFile==='missing');
 },
 showShelf(){if(this.database)return;this.popover?.close();this.renderSidebar();this.root.classList.remove('yr-reading','yr-chrome-top','yr-chrome-bottom','yr-cursor-hidden');if(this.shelfArea?.isConnected&&this.root.contains(this.shelfArea)){this.paintShelfTitle();this.searchInput.value=this.query;this.renderBooks();this.sizeShelfSearch();this.updateShelfActivity();this.rememberSession();return;}
  this.shelfResize?.disconnect();this.root.replaceChildren();const header=el('header','yr-header'),left=el('div','yr-shelf-heading'),line=el('div','yr-shelf-title-line');this.shelfTitle=el('h1');this.paintShelfTitle();this.shelfDots=el('span','yr-shelf-dots');this.shelfDots.setAttribute('role','status');this.shelfDots.setAttribute('aria-label','正在刷新书架');for(let i=0;i<3;i++)this.shelfDots.append(el('i'));line.append(this.shelfTitle,this.shelfDots);this.shelfCaption=el('p','yr-muted');left.append(line,this.shelfCaption);
  const tools=el('div','yr-tools yzc-space-actions');tools.dataset.spaceActions='reader';const anchor=el('div','yr-search-anchor'),search=el('div','yr-shelf-search'),input=el('input');input.type='search';input.placeholder='搜索书名或作者';input.setAttribute('aria-label','搜索书名或作者');input.value=this.query;input.inert=!this.searchOpen;search.append(input);search.classList.toggle('is-open',!!this.searchOpen);this.searchBox=search;this.searchInput=input;input.addEventListener('input',()=>{this.query=input.value;this.renderBooks();this.rememberSession();});input.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();this.toggleShelfSearch(false);}});
  this.searchButton=button('搜索书架',()=>this.toggleShelfSearch(!this.searchOpen),'iconSearch');anchor.append(search,this.searchButton);this.refreshButton=button('刷新书架',()=>this.refreshShelf({spin:true}),'iconRefresh');const folder=button('导入课程文件夹',()=>this.pickCourse(undefined,folder),'iconFolder');folder.setAttribute('aria-haspopup','menu');folder.setAttribute('aria-expanded','false');tools.append(anchor,this.refreshButton,button('排序',()=>this.sortMenu(),'iconSort'),folder,button('导入书籍',()=>this.pickFiles(),'iconAdd'),button('打开藏书数据库',()=>this.openDatabase(),'iconDatabase'),button('书房设置',()=>this.settings(),'iconSettings'));header.append(left,tools);this.root.append(header);revealContent(left);this.shelfArea=el('div','yr-shelf-scroll');this.shelfGrid=el('div','yr-grid');this.shelfEmpty=el('div','yr-empty');this.shelfArea.append(this.shelfGrid,this.shelfEmpty);this.root.append(this.shelfArea);this.shelfKey=undefined;const area=this.shelfArea;area.addEventListener('scroll',()=>{if(this.shelfArea!==area||!area.isConnected)return;this.shelfPositions??=new Map();this.shelfPositions.set(this.shelfKey,area.scrollTop);this.rememberSession();},{passive:true});this.shelfResize=new ResizeObserver(()=>this.sizeShelfSearch());this.shelfResize.observe(header);this.renderBooks();this.sizeShelfSearch();this.updateShelfActivity();this.rememberSession();
 },
 sizeShelfSearch(){if(!this.searchOpen||!this.searchButton?.isConnected)return;const available=this.searchButton.getBoundingClientRect().left-this.shelfTitle.getBoundingClientRect().right-46;this.searchBox.style.setProperty('--yr-search-width',Math.min(280,Math.max(80,available))+'px');},
 toggleShelfSearch(open){this.searchOpen=open;this.sizeShelfSearch();this.searchBox?.classList.toggle('is-open',open);if(this.searchInput){this.searchInput.inert=!open;if(open)this.searchInput.focus();else{this.searchButton?.focus();if(this.query){this.query='';this.searchInput.value='';this.renderBooks();}}}this.searchButton?.setAttribute('aria-expanded',String(open));},
 selectShelf(filter){this.filter=filter;this.query='';this.shelf();},
 renderBooks(){const area=this.shelfArea;if(!area?.isConnected)return;this.shelfPositions??=new Map();const key=this.filter+'|'+this.query,previousKey=this.shelfKey,order=this.library.config.sortOrder||{primary:'lastRead',direction:'desc',secondary:''},sorted=[...this.library.books].sort((a,b)=>compareBooks(a,b,order)),query=this.query.toLowerCase(),books=sorted.filter(b=>(this.filter==='all'||this.filter==='reading'&&b.status==='正在阅读'||this.filter==='done'&&b.status==='已读完'||b.lists.includes(this.filter))&&(!query||`${b.title} ${b.author}`.toLowerCase().includes(query)));const caption=`共 ${books.length} 本`;if(this.shelfCaption.textContent!==caption)this.shelfCaption.textContent=caption;reconcileCards(this,sorted,new Set(books.map(b=>b.id)));if(this.shelfGrid.hidden===!!books.length)this.shelfGrid.hidden=!books.length;if(this.shelfEmpty.hidden===!books.length)this.shelfEmpty.hidden=!!books.length;if(!books.length){
   const noMatches=!!this.query&&sorted.some(book=>this.filter==='all'||book.lists.includes(this.filter)||this.filter==='reading'&&book.status==='正在阅读'||this.filter==='done'&&book.status==='已读完');
   const name=this.activeList();
   const actions=el('div','yr-empty-actions');
   if(!noMatches){
    if(name&&sorted.length)actions.append(button('添加已有藏书',()=>this.manageListBooks(name)));
    actions.append(button(name?'导入新书':'导入书籍',()=>this.pickFiles()));
   }
   this.shelfEmpty.replaceChildren(el('h2','',noMatches?'没有找到这本书':'把下一本好书放在这里'),noMatches?el('p','yr-muted','试试其他书名或作者。'):actions);
  }
  this.shelfKey=key;
  if(previousKey!==key){
   cancelAnimationFrame(this.shelfRestoreFrame);
   this.shelfRestoreFrame=requestAnimationFrame(()=>{
    if(this.shelfArea===area&&area.isConnected)area.scrollTop=this.shelfPositions.get(key)||0;
   });
  }
 },
 updateShelfActivity(){const visible=!!this.shelfBusy&&!!this.shelfFeedback;if(this.shelfDots){this.shelfDots.dataset.active=String(visible);this.shelfDots.setAttribute('aria-hidden',String(!visible));}if(this.refreshButton){this.refreshButton.disabled=visible;this.refreshButton.setAttribute('aria-busy',String(visible));}},
 refreshShelf({spin=false,load,checkMapped=false}={}){if(spin&&!this.shelfFeedback){this.shelfFeedback=true;this.shelfFeedbackStarted=performance.now();spinRefresh(this.refreshButton);this.updateShelfActivity();}if(this.shelfReload)return this.shelfReload;if(!load&&!this.library.config.avID){this.shelfFeedback=false;this.updateShelfActivity();return Promise.resolve();}this.shelfBusy=true;this.updateShelfActivity();
  const job=Promise.resolve().then(async()=>{try{await(load?load():this.library.refresh());if(spin||checkMapped)await this.refreshMapped?.(spin||this.shelfFeedback);if(!this.current&&!this.database&&this.shelfArea?.isConnected)this.renderBooks();}finally{const remaining=this.shelfFeedback?280-(performance.now()-this.shelfFeedbackStarted):0;if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));this.shelfBusy=false;this.shelfFeedback=false;this.updateShelfActivity();if(this.shelfReload===job)this.shelfReload=undefined;}});this.shelfReload=job;return job;
 },
};
