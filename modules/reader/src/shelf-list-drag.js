import {el,report} from './dom.js';
import {motion,playMotion} from '../../../shared/motion.js';

const thumbWidth=64,thumbHeight=96;
const point=(x,y)=>`translate3d(${x}px,${y}px,0)`;

export class ShelfListDrag {
 constructor(ui){
  this.ui=ui;
  this.root=ui.root;
  this.doc=this.root.ownerDocument;
  this.win=this.doc.defaultView;
  this.stop=new this.win.AbortController();
  const {signal}=this.stop;
  this.root.addEventListener('pointerdown',this.down,{signal});
  this.root.addEventListener('click',event=>{
   if(!this.suppressClick||!event.detail)return;
   this.suppressClick=false;
   event.preventDefault();event.stopImmediatePropagation();
  },{signal,capture:true});
  this.root.addEventListener('dragstart',event=>{
   if(event.target.closest?.('.yr-book'))event.preventDefault();
  },{signal});
 }

 down=event=>{
  if(this.drag||event.button!==0||!event.isPrimary||event.pointerType==='touch')return;
  this.suppressClick=false;
  const card=event.target.closest?.('.yr-book');
  if(!card||!this.ui.shelfGrid?.contains(card)||event.target.closest('.yr-book-menu,.yr-relink')||!this.ui.lists().length)return;
  const entry=this.ui.bookCards?.get(card.dataset.book);
  if(!entry)return;
  const abort=new this.win.AbortController(),signal=abort.signal;
  this.drag={entry,card,abort,pointer:event.pointerId,x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY};
  this.doc.addEventListener('pointermove',this.move,{capture:true,passive:false,signal});
  this.doc.addEventListener('pointerup',this.up,{capture:true,signal});
  this.doc.addEventListener('pointercancel',event=>{if(event.pointerId===this.drag?.pointer)this.cancel();},{signal});
  this.doc.addEventListener('scroll',this.schedule,{capture:true,passive:true,signal});
  this.win.addEventListener('blur',this.cancel,{signal});
  this.win.addEventListener('keydown',event=>{
   if(event.key!=='Escape'||!this.drag?.preview)return;
   event.preventDefault();event.stopImmediatePropagation();this.cancel();
  },{capture:true,signal});
 };

 move=event=>{
  const drag=this.drag;
  if(!drag||event.pointerId!==drag.pointer)return;
  drag.x=event.clientX;drag.y=event.clientY;
  if(!drag.preview){
   if(Math.hypot(drag.x-drag.startX,drag.y-drag.startY)<6)return;
   this.landing?.cancel();
   const rect=drag.entry.cover.getBoundingClientRect();
   const offset=(position,start,size,thumb)=>Math.max(0,Math.min(1,(position-start)/Math.max(1,size)))*thumb;
   drag.offsetX=offset(drag.startX,rect.left,rect.width,thumbWidth);
   drag.offsetY=offset(drag.startY,rect.top,rect.height,thumbHeight);
   drag.preview=el('div','yr-book-drag-preview');
   drag.preview.setAttribute('aria-hidden','true');
   drag.preview.inert=true;
   const cover=drag.entry.cover.cloneNode(true);
   const image=cover.querySelector('img');
   if(image)image.loading='eager';
   drag.preview.append(cover);
   this.doc.body.append(drag.preview);
   this.doc.documentElement.dataset.yrDraggingBook='';
   drag.card.dataset.listDragging='';
   this.suppressClick=true;
   this.win.getSelection()?.removeAllRanges();
   try{this.root.setPointerCapture?.(drag.pointer);}catch{/* Document listeners still track the pointer. */}
   this.paint();
  }
  event.preventDefault();
  this.schedule();
 };

 schedule=()=>{
  if(this.frame||!this.drag?.preview)return;
  this.frame=this.win.requestAnimationFrame(()=>{this.frame=0;this.paint();});
 };

 paint(){
  const drag=this.drag;
  if(!drag?.preview)return;
  if(!drag.card.isConnected||drag.card.hidden||this.ui.current||this.ui.database){this.cancel();return;}
  const list=this.ui.shelfSidebar?.list;
  const hit=this.doc.elementFromPoint(drag.x,drag.y)?.closest('.yr-list-card');
  const next=list?.contains(hit)?hit:undefined;
  if(drag.target!==next){
   if(drag.target)delete drag.target.dataset.bookDrop;
   drag.target=next;
  }
  if(next){
   const state=drag.entry.book.lists.includes(next.dataset.booklist)?'existing':'ready';
   if(next.dataset.bookDrop!==state)next.dataset.bookDrop=state;
  }
  drag.preview.style.transform=point(drag.x-drag.offsetX,drag.y-drag.offsetY);
  if(!list||list.scrollHeight<=list.clientHeight)return;
  const {left,right,top,bottom}=list.getBoundingClientRect();
  if(drag.x<left||drag.x>right||drag.y<top||drag.y>bottom)return;
  const edge=28;
  const distance=drag.y<top+edge?drag.y-top-edge:Math.max(0,drag.y-bottom+edge);
  const before=list.scrollTop;
  if(distance){list.scrollTop+=distance*.33;if(list.scrollTop!==before)this.schedule();}
 }

 up=event=>{
  const drag=this.drag;
  if(!drag||drag.pointer!==event.pointerId)return;
  if(drag.preview){
   event.preventDefault();
   drag.x=event.clientX;drag.y=event.clientY;this.paint();
  }
  this.finish(true);
 };

 cancel=()=>this.finish(false);

 finish(drop){
  const drag=this.drag;
  if(!drag)return;
  this.drag=undefined;drag.abort.abort();
  if(this.frame)this.win.cancelAnimationFrame(this.frame);this.frame=0;
  if(!drag.preview)return;
  delete this.doc.documentElement.dataset.yrDraggingBook;
  delete drag.card.dataset.listDragging;
  const target=drop?drag.target:undefined;
  const ready=target?.dataset.bookDrop==='ready';
  if(drag.target)delete drag.target.dataset.bookDrop;
  if(this.root.hasPointerCapture?.(drag.pointer))this.root.releasePointerCapture(drag.pointer);
  const rect=ready?target.getBoundingClientRect():undefined;
  const from=drag.preview.style.transform;
  const to=rect?point(rect.left+rect.width/2-thumbWidth/2,rect.top+Math.min(rect.height/2,28)-thumbHeight/2):from;
  const animation=playMotion(drag.preview,[{transform:from,opacity:1},{transform:to+' scale(.72)',opacity:0}],rect?motion.settle:motion.feedback);
  const remove=()=>{
   drag.preview.remove();
   if(this.landing===animation)this.landing=undefined;
  };
  if(animation){
   this.landing=animation;
   void animation.finished.then(remove,remove);
  }else remove();
  if(ready)void this.ui.addToList(drag.entry.book,target.dataset.booklist).catch(report);
  else if(target)this.ui.notify?.('这本书已在该书单中',2200);
 }

 dispose(){this.cancel();this.landing?.cancel();this.stop.abort();}
}
