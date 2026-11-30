export const schema={title:['书名','block'],author:['作者','text'],format:['格式','select'],kind:['内容类型','select'],serial:['连载状态','select'],cover:['封面','mAsset'],file:['文件','mAsset'],lists:['书单','mSelect'],status:['阅读状态','select'],progress:['阅读进度','number'],lastRead:['最近阅读','date'],published:['出版时间','date'],fingerprint:['文件指纹','text']};
export const readerStateRoot='/data/storage/petal/yzc-Siyuan-reading/reader';
export const readerAssetRoot='assets/yzc-reader/books/';
export function bookPaths(id){
 if(!/^\d{14}-[a-z0-9]{7}$/.test(id))throw Error('无效藏书 ID');
 return {assets:readerAssetRoot+id+'/',state:readerStateRoot+'/books/'+id};
}
export function nodeID(){return new Date().toISOString().replace(/\D/g,'').slice(0,14)+'-'+crypto.randomUUID().replaceAll('-','').slice(0,7);}
export function cellValue(type,value){switch(type){case'block':return{block:{content:value}};case'text':return{text:{content:value||''}};case'select':case'mSelect':return{mSelect:(Array.isArray(value)?value:[value]).filter(Boolean).map(content=>({content,color:'7'}))};case'mAsset':return{mAsset:value?[{type:/\.(svg|png|jpe?g|webp|gif|avif)$/i.test(value)?'image':'file',name:value.split('/').pop(),content:value}]:[]};case'number':return{number:{content:Number(value)||0,isNotEmpty:true}};case'date':return{date:{content:value||0,isNotEmpty:!!value,hasEndDate:false,isNotTime:false}};}}
export function readValue(value){if(!value)return'';switch(value.type){case'block':return value.block?.content||'';case'text':return value.text?.content||'';case'select':return value.mSelect?.[0]?.content||'';case'mSelect':return value.mSelect?.map(v=>v.content)||[];case'mAsset':return value.mAsset?.[0]?.content||'';case'number':return value.number?.content||0;case'date':return value.date?.content||0;default:return'';}}
export function decodeText(buffer){const b=new Uint8Array(buffer);if(b[0]===255&&b[1]===254)return new TextDecoder('utf-16le').decode(b).replace(/^\uFEFF/,'');if(b[0]===254&&b[1]===255)return new TextDecoder('utf-16be').decode(b).replace(/^\uFEFF/,'');try{return new TextDecoder('utf-8',{fatal:true}).decode(b)}catch{return new TextDecoder('gb18030',{fatal:true}).decode(b)}}
export const chapterPattern=/^(?:第[〇零一二三四五六七八九十百千万两\d]+[章节卷部篇回][\s　:：·、.]*.{0,65}|(?:序章|序言|前言|后记|尾声|楔子|引言)|chapter\s+[\divxlc]+[\s:.-]*.{0,65})$/i;
export function stableHash(text){let h=2166136261;for(let i=0;i<text.length;i++)h=Math.imul(h^text.charCodeAt(i),16777619);return(h>>>0).toString(36);}
export function safeAsset(path){try{return typeof path==='string'&&/^assets\/[\w\-./%\u0080-\uffff]+$/.test(path)&&!decodeURIComponent(path).split('/').includes('..');}catch{return false;}}
