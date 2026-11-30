import{el,button}from'./dom.js';import{popover,dropdown}from'./controls.js';import{sortFields as fields}from'./shelf-order.js';import{shelfViewMethods}from'./shelf-view.js';export{compareBooks}from'./shelf-order.js';
import {shelfListMethods} from './shelf-lists.js';
import {editBook} from './book-edit.js';
import {relinkBook} from './relink.js';
export const shelfMethods={...shelfViewMethods,...shelfListMethods,edit:editBook,relinkBook,
 bookMenu(book,anchor){const list=this.activeList();this.popover?.close();this.popover=popover(anchor,(panel,close)=>{panel.append(button('编辑藏书信息',()=>{close();this.edit(book);}));if(list)panel.append(button('从当前书单移除',()=>{close();return this.removeFromList(book,list);}));if(this.filter==='reading')panel.append(button('标为未读',async()=>{
  close();
  await this.library.markBookUnread(book);
  this.shelf();
  this.notify?.('已标为未读',2300);
 }));panel.append(button('删除书籍',async()=>{close();await this.deleteBook(book);}));if(book.format==='EPUB'&&this.library.config.weread)panel.append(button('查看想法同步状态',async()=>{close();const c=await this.weread.cache(book);this.thoughtStatus(c);}),button('更新书友想法',async()=>{close();await this.syncThoughts(book,true);}));if(book.kind==='系列课程')panel.append(button('更新课程内容',()=>{close();return this.pickCourse(book);}),button('文件管理',()=>{close();return this.manageCourseFiles(book);}));},{label:'书籍操作'});},
 sortMenu(){const anchor=this.root.querySelector('[aria-label="排序"]');if(this.popover?.panel.isConnected&&!this.popover.panel.inert){this.popover.close();return;}const order={primary:'lastRead',direction:'desc',secondary:'',...this.library.config.sortOrder};this.popover=popover(anchor,(panel)=>{panel.setAttribute('role','group');panel.append(el('div','yr-menu-heading','排序'));const save=async()=>{this.library.config.sortOrder={...order};await this.library.saveConfig();this.renderBooks();};for(const[label,key,choices]of[['排序依据','primary',fields],['方向','direction',[{value:'asc',label:'升序'},{value:'desc',label:'降序'}]],['其次按','secondary',[{value:'',label:'无'},...fields]]]){const row=el('div','yr-sort-row'),select=dropdown(label,choices,order[key],v=>{order[key]=v;void save();});row.append(el('span','',label),select.root);panel.append(row);}},{label:'书架排序',className:'yr-sort-menu'});},
};
