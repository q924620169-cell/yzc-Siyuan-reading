import {canonicalUrl,digest,type Article,type ArticleBody,type Source,type ApiVersion} from './model';
import {plain,safeHtml} from './content';
import type {RemoteClient} from './kernel';
import {withWorkspaceLock,type Repository} from './storage';
export interface Mapping {id:string;title:string;url:string;author?:string;published?:string;summary?:string;body?:string;cover?:string;titleZh?:string;summaryZh?:string;version?:string;
  /** Listing flags telling whether an entry already has a readable generated or translated body. */
  rewriteReady?:string;translationReady?:string}
export interface Endpoint {path:string;items?:string;body?:string;title?:string;status?:string;stale?:string;format?:'html'|'markdown'|'text';blocks?:string;blockHtml?:string;blockText?:string;
  /** A Chinese asset bundled in the detail response: one request yields original, rewrite and its state. */
  asset?:{body:string;title?:string;stale?:string;status?:string;reason?:string;format?:'html'|'markdown'|'text'}}
export interface DirectoryFields {id:string;name:string;category?:string;platform?:string;siteUrl?:string;autoRewrite?:string}
export interface IconEndpoint {path:string;domainParam?:string;sizeParam?:string;size?:number;skipHosts?:string[]}
export interface ApiServiceConfig {
 id:string;name:string;baseUrl:string;list:Endpoint;fields:Mapping;detail?:Endpoint;directory?:Endpoint;
 directoryFields?:DirectoryFields;rewrite?:Endpoint;translation?:Endpoint;
 params?:Record<string,string>;pagination?:{mode:'cursor'|'page'|'offset';param:string;sizeParam?:string;size:number;next?:string;hasMore?:string;maxPages?:number;start?:number};
 icon?:IconEndpoint|null;
 /** Shared across devices as a fact only; the credentials themselves never leave this device. */
 requiresAuth?:boolean;
}
const DAY=86400000,MINUTE=60000,READY_STATES=['ready','completed','complete','done','success'],ACTIVE_STATES=['processing','queued','not_ready','retrying','waiting','pending','running'];
/** A readable asset stays trusted for a week; anything still unfinished is re-checked after a few minutes. */
const READY_TTL=7*DAY,ACTIVE_TTL=5*MINUTE;
export const qmreader=():ApiServiceConfig=>({id:'qmreader',name:'QMReader',baseUrl:'https://rss.qiaomu.ai',list:{path:'/api/sources/{source}/entries',items:'entries'},
 fields:{id:'id',title:'title',url:'link',author:'author',published:'published',summary:'summary',body:'content',cover:'image',titleZh:'titleZh',summaryZh:'summaryZh',version:'contentHash',rewriteReady:'rewriteReady',translationReady:'assets.translation'},
 detail:{path:'/api/entry/{id}',items:'entry',asset:{body:'rewrite.body',title:'rewrite.title',stale:'rewrite.stale',status:'readingState.rewrite.status',reason:'readingState.rewrite.reason',format:'markdown'}},
 directory:{path:'/api/sources',items:'sources'},directoryFields:{id:'id',name:'name',category:'category',siteUrl:'siteUrl',autoRewrite:'autoRewrite'},
 rewrite:{path:'/api/entry/{id}/rewrite',body:'rewrite.body',title:'rewrite.title',status:'status',stale:'rewrite.stale',format:'markdown'},
 translation:{path:'/api/entry/{id}/translation',blocks:'translation.content',blockHtml:'targetHtml',blockText:'target',status:'status',stale:'translation.stale',format:'html'},
 pagination:{mode:'cursor',param:'cursor',sizeParam:'limit',size:40,next:'nextCursor',hasMore:'hasMore',maxPages:1},
 icon:{path:'/favicons',domainParam:'domain_url',sizeParam:'sz',size:68,skipHosts:['mp.weixin.qq.com']}});
const BUILTIN=qmreader();
/**
 * Configurations saved before an upstream capability existed keep working: missing optional members are
 * filled in from the built-in definition of that very same service. An explicit `null` opts out, and
 * nothing a user already set is ever replaced.
 */
export function withBuiltin(c:ApiServiceConfig):ApiServiceConfig {
  if(c.id!==BUILTIN.id||canonicalUrl(c.baseUrl)!==canonicalUrl(BUILTIN.baseUrl))return c;
  return{...c,
    fields:{...Object.fromEntries((['rewriteReady','translationReady'] as const).filter(key=>c.fields[key]===undefined).map(key=>[key,BUILTIN.fields[key]])),...c.fields},
    detail:c.detail?{...c.detail,...(c.detail.asset||c.detail.items!==BUILTIN.detail!.items?{}:{asset:BUILTIN.detail!.asset})}:c.detail,
    directoryFields:c.directoryFields?{siteUrl:BUILTIN.directoryFields!.siteUrl,autoRewrite:BUILTIN.directoryFields!.autoRewrite,...c.directoryFields}:c.directoryFields,
    icon:c.icon===undefined?BUILTIN.icon:c.icon};
}
/** A bounded property path, never an expression or executable template. */
export function field(value:unknown,path?:string):any {if(!path)return value;let v:any=value;for(const key of path.split('.')){if(!/^[\w-]+$/.test(key)||['__proto__','constructor','prototype'].includes(key))return undefined;v=v!=null&&Object.prototype.hasOwnProperty.call(v,key)?v[key]:undefined;}return v;}
const str=(v:unknown)=>typeof v==='string'||typeof v==='number'?String(v):'';
export function apiText(value:string,format='html',base=''):string {
 if(!value.trim())return '';
 if(format==='markdown'){
  const lute=(globalThis as any).Lute?.New?.();if(lute)return safeHtml(lute.Md2HTML(value),base);
  // Conservative offline fallback when the host Markdown renderer is absent.
  return safeHtml(value.split(/\n\s*\n/).map(p=>'<p>'+p.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>')+'</p>').join(''),base);
 }
 return safeHtml(format==='text'?value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').split(/\n\s*\n/).map(p=>'<p>'+p+'</p>').join(''):value,base);
}
/** Readable means real text, not merely a non-empty field: feeds often fill `content` with notes or links. */
export const readableText=(html:string|undefined,min=1):boolean=>!!html&&plain(html).trim().length>=min;
function originalText(html:string,title:string):boolean {
 const normalized=(text:string)=>text.replace(/\s+/g,' ').trim();
 const doc=new DOMParser().parseFromString(html,'text/html'),text=normalized(doc.body.textContent??'');
 if(doc.querySelector('img[src]'))return true;
 if(!text||text===normalized(title))return false;
 for(const link of doc.querySelectorAll('a')){
  const label=normalized(link.textContent??'');
  if(label===normalized(title)||/^https?:\/\/\S+$/.test(label)||/^(?:(?:查看|阅读|打开|前往|收听)(?:原文|原始媒体|原始链接|节目|播客)|read (?:more|the original)|listen now)[\s↗→]*$/i.test(label))link.remove();
 }
 const content=normalized(doc.body.textContent??'');
 if(!content||/^https?:\/\/\S+$/.test(content))return false;
 const blocks=[...doc.body.children].map(node=>normalized(node.textContent??'')).filter(Boolean);
 const metadata=/^(?:(?:节目简介|节目详情|章节时间轴|时间轴|章节列表|show notes|timestamps|chapters)\s*[:：]?|(?:时长|发布时间|发布日期|主持人|嘉宾|duration|released)\s*[:：].*)$/i;
 const timeline=/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?)[\s\-–：:]/;
 return !blocks.length||!blocks.every(block=>block===normalized(title)||metadata.test(block)||(blocks.some(part=>metadata.test(part))&&timeline.test(block)));
}
export function validateApi(c:ApiServiceConfig):void {
 if(!c||!c.id||!c.name||!canonicalUrl(c.baseUrl)||!c.list?.path||!c.fields?.id||!c.fields.title||!c.fields.url)throw Error('API 配置需要服务 ID、名称、Base URL、列表路径和 id/title/url 映射。');
 if(!/^[\w-]{1,80}$/.test(c.id))throw Error('服务 ID 仅支持字母、数字、下划线和短横线。');
 for(const ep of[c.list,c.directory,c.detail,c.rewrite,c.translation])if(ep){const u=new URL(ep.path.replace(/\{\w+\}/g,'test'),c.baseUrl);if(u.origin!==new URL(c.baseUrl).origin||!canonicalUrl(u.href))throw Error('API 接口必须与 Base URL 同源，避免认证信息泄露。');}
 for(const ep of[c.icon])if(ep){const u=new URL((ep as {path:string}).path.replace(/\{\w+\}/g,'test'),c.baseUrl);if(u.origin!==new URL(c.baseUrl).origin||!canonicalUrl(u.href))throw Error('API 接口必须与 Base URL 同源，避免认证信息泄露。');}
 if(c.pagination&&(!['cursor','page','offset'].includes(c.pagination.mode)||!Number.isInteger(c.pagination.size)||c.pagination.size<1||c.pagination.size>200))throw Error('分页大小须为 1–200，模式须为 cursor/page/offset。');
}
export type DirectoryEntry={id:string;name:string;category?:string;platform?:string;siteUrl?:string;autoRewrite?:boolean};
export interface OpenedBody {first:Promise<ArticleBody>;done:Promise<ArticleBody>}
export class ApiSources {
  /** Service definitions and credentials are small files read on nearly every request; memoise them briefly. */
  private memo=new Map<string,{at:number;value:unknown}>();
  private enriched=new Map<string,number>();
  changed?:()=>Promise<void>;
  constructor(readonly repo:Repository,readonly remote:RemoteClient){}
  private async cached<T>(key:string,load:()=>Promise<T>):Promise<T>{const hit=this.memo.get(key);if(hit&&Date.now()-hit.at<60000)return hit.value as T;const value=await load();this.memo.set(key,{at:Date.now(),value});return value;}
  private forget():void{this.memo.clear();}
  async services():Promise<ApiServiceConfig[]>{return this.repo.apiServices();}
  async config(id:string):Promise<ApiServiceConfig>{const c=(await this.services()).find(c=>c.id===id);if(!c)throw Error('此订阅引用的 API 服务已删除，请重新配置服务。');const full=withBuiltin({...c});validateApi(full);return full;}
  async save(c:ApiServiceConfig,headers?:Record<string,string>):Promise<void>{validateApi(c);if(headers&&Object.entries(headers).some(([k,v])=>!/^[-\w]+$/.test(k)||typeof v!=='string'||/[\r\n]/.test(v)))throw Error('请求头格式无效。');
   if(headers)await this.repo.io.save('api-auth-'+c.id+'.json',headers);
   this.forget();c={...c,requiresAuth:Object.keys(await this.headers(c.id)).length>0||(!headers&&c.requiresAuth===true)};
   await this.repo.changeApiServices(list=>[...list.filter(x=>x.id!==c.id),c]);
   await this.repo.update(state=>{for(const s of state.sources)if(s.api?.serviceId===c.id){delete s.error;delete s.retryAfter;delete s.failures;}});
   this.forget();await this.changed?.();}
  async remove(id:string):Promise<void>{if(this.repo.state.sources.some(s=>s.api?.serviceId===id))throw Error('该服务仍有订阅引用，请先在订阅管理中取消这些订阅。');this.forget();await this.repo.changeApiServices(list=>list.filter(c=>c.id!==id));await this.repo.io.remove('api-auth-'+id+'.json');this.forget();await this.changed?.();}
  private async headers(id:string):Promise<Record<string,string>>{return await this.cached('auth:'+id,async()=>await this.repo.io.load('api-auth-'+id+'.json') as Record<string,string>??{}) as Record<string,string>;}
  private url(c:ApiServiceConfig,ep:string|{path:string},source='',id=''):URL {const u=new URL((typeof ep==="string"?ep:ep.path).replace(/\{source\}/g,encodeURIComponent(source)).replace(/\{id\}/g,encodeURIComponent(id)),c.baseUrl);if(u.origin!==new URL(c.baseUrl).origin||!canonicalUrl(u.href))throw Error('API 请求地址无效或跨域。');return u;}
  private async get(c:ApiServiceConfig,u:URL):Promise<any>{
    const h=await this.headers(c.id);
    // A service brought over by sync without its credentials fails once with advice, instead of hammering the endpoint.
    if(c.requiresAuth&&!Object.keys(h).length)throw Error('此 API 服务需要认证：请在本机「RSS 设置 → API 服务」中填写请求头。');
    try{const r=await this.remote.get(u.href,h);const j=JSON.parse(r.body);if(!j||typeof j!=='object'||j.error||j.code&&j.code!==200)throw Error();return j;}
    catch{throw Error('API 请求失败或返回无效 JSON，请检查服务连接、认证和限流状态。');}
  }
  async directory(id:string):Promise<DirectoryEntry[]>{const c=await this.config(id);if(!c.directory)return[];const items=field(await this.get(c,this.url(c,c.directory.path)),c.directory.items);if(!Array.isArray(items))throw Error('来源目录映射未找到数组。');const f=c.directoryFields??{id:'id',name:'name'};
   return items.slice(0,2000).filter(x=>x.enabled!==false).map(x=>({id:str(field(x,f.id)),name:str(field(x,f.name)),category:str(field(x,f.category)),platform:str(field(x,f.platform)),siteUrl:canonicalUrl(str(field(x,f.siteUrl)))||undefined,autoRewrite:typeof field(x,f.autoRewrite)=='boolean'?field(x,f.autoRewrite):undefined})).filter(x=>x.id&&x.name);}
  /** Fill in site address and rewrite dependency for subscriptions added before the directory offered them. */
  async enrich(sources:Source[]):Promise<void>{
   for(const serviceId of new Set(sources.filter(s=>s.api&&(!s.siteUrl||s.api.autoRewrite===undefined)).map(s=>s.api!.serviceId))){
    const last=this.enriched.get(serviceId);if(last&&Date.now()-last<3600_000)continue;this.enriched.set(serviceId,Date.now());
    let entries:DirectoryEntry[];try{entries=await this.directory(serviceId);}catch{continue;}
    await this.repo.update(s=>{for(const source of s.sources){if(source.api?.serviceId!==serviceId)continue;const entry=entries.find(e=>e.id===source.api!.sourceKey);if(!entry)continue;if(entry.siteUrl&&!source.siteUrl)source.siteUrl=entry.siteUrl;if(entry.autoRewrite!==undefined&&source.api!.autoRewrite===undefined)source.api!.autoRewrite=entry.autoRewrite;}});
   }
  }
  /** A stable address of the native site icon; absent for shared platform domains such as WeChat accounts. */
  async icon(serviceId:string|undefined,siteUrl:string|undefined):Promise<string|undefined>{
   const list=await this.services(),c=serviceId?list.find(x=>x.id===serviceId):list.find(x=>withBuiltin({...x}).icon);if(!c)return;
   const icon=withBuiltin({...c}).icon;if(!icon||!siteUrl)return;let host:string;try{host=new URL(siteUrl).hostname;}catch{return;}
   if((icon.skipHosts??[]).includes(host))return;
   const u=new URL(icon.path,c.baseUrl);u.searchParams.set(icon.domainParam??'domain_url',siteUrl);if(icon.size)u.searchParams.set(icon.sizeParam??'sz',String(icon.size));return canonicalUrl(u.href)||undefined;
  }
  async listing(source:Source,more=false):Promise<{title:string;items:{article:Article;body:ArticleBody}[];cursor?:string;waiting?:number;unready?:string[]}> {
  const c=await this.config(source.api!.serviceId),p=c.pagination,items:{article:Article;body:ArticleBody}[]=[],seen=new Set<string>(),unready:string[]=[];let cursor=more?source.api!.cursor:undefined,next:string|undefined,waiting=0;
  // Podcasts that only become readable through a generated rewrite stay out of the list until upstream reports it ready.
  const depends=source.api?.category==='podcast'&&source.api.autoRewrite===true;
  if(more&&!cursor)return{title:source.title,items};
  for(let page=0;page<Math.min(10,p?.maxPages??1);page++){
   const u=this.url(c,source.api!.listUrl?{path:source.api!.listUrl}:c.list.path,source.api!.sourceKey);for(const [k,v]of Object.entries(c.params??{}))u.searchParams.set(k,v.replaceAll('{source}',source.api!.sourceKey));
   if(p){if(p.sizeParam)u.searchParams.set(p.sizeParam,String(p.size));if(cursor)u.searchParams.set(p.param,cursor);else if(p.mode!=='cursor')u.searchParams.set(p.param,String(p.start??(p.mode==='page'?1:0)));}
   const data=await this.get(c,u),rows=field(data,c.list.items);if(!Array.isArray(rows))throw Error('文章列表映射未找到数组。');
   for(const row of rows.slice(0,200)){const f=c.fields,key=str(field(row,f.id)),url=canonicalUrl(str(field(row,f.url))),title=str(field(row,f.title));if(!key||!title)continue;
    const flag=(path:string|undefined)=>{const value=path?field(row,path):undefined;return typeof value==="boolean"?value:undefined;},rewritten=flag(f.rewriteReady),translated=flag(f.translationReady);
    if(depends&&rewritten!==true&&translated!==true){waiting++;unready.push(await digest('api:'+source.id+':'+key));continue;}
    const id=await digest('api:'+source.id+':'+key),raw=str(field(row,f.body)),candidate=apiText(raw,c.list.format,url),html=raw&&originalText(candidate,title)?candidate:'',rawDate=field(row,f.published),published=typeof rawDate==='number'?(rawDate<1e12?rawDate*1000:rawDate):Date.parse(rawDate)||0;
    items.push({article:{id,sourceId:source.id,sourceType:'api',guid:key,url,title,author:str(field(row,f.author))||source.title,published,summary:plain(str(field(row,f.summary))),titleZh:str(field(row,f.titleZh)),summaryZh:str(field(row,f.summaryZh)),tags:[],later:false,contentKind:html?'feed':'summary',cover:canonicalUrl(str(field(row,f.cover)))||undefined,coverOrigin:'feed',api:{serviceId:c.id,entryId:key,version:str(field(row,f.version)),rewriteReady:rewritten,translationReady:translated}},body:{html:html||apiText(str(field(row,f.summary)),'text',url),kind:html?'feed':'summary',checkedPage:true}});
   }
   next=p?.mode==='cursor'?str(field(data,p.next))||undefined:p&&rows.length>=p.size?String(Number(cursor??p.start??(p.mode==='page'?1:0))+(p.mode==='offset'?p.size:1)):undefined;
   if(p?.hasMore&&field(data,p.hasMore)===false)next=undefined;if(!next)break;if(seen.has(next)||next===cursor){next=undefined;break;}seen.add(next);cursor=next;
  }return{title:source.title,items,cursor:next,waiting,unready};
 }
 private version(data:unknown,ep:Pick<Endpoint,'body'|'title'|'stale'|'status'|'format'>&Partial<Pick<Endpoint,'blocks'|'blockHtml'|'blockText'>>,previous:ApiVersion|undefined,base:string,now:number):ApiVersion {
  let raw=str(field(data,ep.body));
  if(ep.blocks){const blocks=field(data,ep.blocks);raw=Array.isArray(blocks)?blocks.map(b=>str(field(b,ep.blockHtml))||apiText(str(field(b,ep.blockText)),'text',base)).join(''):'';}
  const status=str(field(data,ep.status)),stale=!!ep.stale&&field(data,ep.stale)===true,usable=!status||READY_STATES.includes(status);
  const title=str(field(data,ep.title)),candidate=usable?apiText(raw,ep.format??'html',base):'',fresh=originalText(candidate,title),state=fresh?'ready':usable?'unavailable':status;
  const kept=readableText(previous?.html)&&(!fresh||stale&&!previous?.stale);
  const retry=fresh&&!stale?READY_TTL:kept||stale||ACTIVE_STATES.includes(state)?ACTIVE_TTL:30*MINUTE;
  return{state,html:kept?previous!.html:fresh?candidate:undefined,title:kept?previous!.title:title,checkedAt:now,retryAt:now+retry,stale:(stale||kept)||undefined};
 }
 private async detail(c:ApiServiceConfig,a:Article,out:ArticleBody,now:number):Promise<void> {
  const ep=c.detail!;
  try{
   const data=await this.get(c,this.url(c,ep.path,'',a.api!.entryId)),j=field(data,ep.items),candidate=apiText(str(field(j,c.fields.body)),ep.format,a.url);
   if(originalText(candidate,a.title)){out.html=candidate;out.kind='feed';}
   else if(out.kind==='summary')out.api!.originalKind='来源摘要 / 暂无完整原文';
   else out.api!.error='来源暂未提供完整原文，已保留本地正文。';
   if(ep.asset&&data&&Object.prototype.hasOwnProperty.call(data,ep.asset.body.split('.')[0])){
    out.api!.rewrite=this.version(data,{body:ep.asset.body,title:ep.asset.title,stale:ep.asset.stale,status:ep.asset.status,format:ep.asset.format},out.api?.rewrite,a.url,now);out.api!.bundled=true;
    const reason=str(field(data,ep.asset.reason));if(reason)out.api!.reason=reason;
   }else if(ep.asset&&out.api!.bundled){
    out.api!.rewrite=this.version({},ep.asset,out.api!.rewrite,a.url,now);
   }
  }catch{out.api!.error='详情暂不可用，已保留本地正文。';}
 }
 private async asset(kind:'rewrite'|'translation',c:ApiServiceConfig,a:Article,out:ArticleBody,now:number,sameVersion:boolean):Promise<void> {
  const ep=c[kind];if(!ep)return;const previous=out.api?.[kind];
  if(previous?.retryAt&&previous.retryAt>now&&sameVersion)return;
  // The listing already said there is no such asset: no request, and an older cached one stays readable.
  if(kind==='translation'&&a.api?.translationReady===false){out.api!.translation={...previous,state:'unavailable',stale:!!previous?.html||undefined,checkedAt:now,retryAt:now+READY_TTL};return;}
  let v:ApiVersion;
  try{v=this.version(await this.get(c,this.url(c,ep.path,'',a.api!.entryId)),ep,previous,a.url,now);}
  catch{v={...previous,state:'network-error',stale:previous?.stale||(!sameVersion&&!!previous?.html)||undefined,checkedAt:now,retryAt:now+MINUTE};out.api!.error='第三方中文接口暂不可用，可以继续阅读缓存或原文。';}
  out.api![kind]=v;
 }
 private trusted(cached:ArticleBody,a:Article,now:number):boolean {
  if(!cached.api||cached.api.version!==a.api?.version||!cached.api.checkedAt)return false;
  const versions=[cached.api.rewrite,cached.api.translation].filter(Boolean);
  return (!cached.api.error||now-cached.api.checkedAt<MINUTE)&&versions.every(version=>version!.retryAt>now)&&
   now-cached.api.checkedAt<(cached.kind!=='summary'||versions.some(version=>readableText(version!.html))?READY_TTL:ACTIVE_TTL);
 }
 /** Settles original, rewrite and translation. `paint` is called as soon as a readable body exists. */
 async body(a:Article,cached:ArticleBody,paint?:(body:ArticleBody)=>void):Promise<ArticleBody>{
  const c=await this.config(a.api!.serviceId),now=Date.now();
  if(this.trusted(cached,a,now))return cached;
  const source=this.repo.state.sources.find(s=>s.id===a.sourceId);
  const originalComplete=cached.kind!=='summary'&&originalText(cached.html,a.title),sameVersion=cached.api?.version===a.api?.version;
  const out:ArticleBody={...cached,kind:originalComplete?cached.kind:'summary',checkedPage:true,api:{...cached.api,serviceName:c.name,originalKind:originalComplete?'订阅正文（完整度由来源决定）':'来源摘要 / 暂无完整原文',version:a.api?.version,error:undefined,reason:undefined,checkedAt:now}};
  if(source?.api?.category==='podcast')out.api!.originalKind='节目简介 / 来源正文，未确认是完整文字稿';
  if(c.detail)await this.detail(c,a,out,now);
  // Only services that do not bundle the rewrite need the separate request before anything can be read.
  if(!out.api!.bundled)await this.asset('rewrite',c,a,out,now,sameVersion);
  paint?.({...out,api:{...out.api!}});
  await this.asset('translation',c,a,out,now,sameVersion);
  if(source?.api?.category==='podcast'&&source.api.autoRewrite===true&&!readableText(out.api!.rewrite?.html)&&!readableText(out.api!.translation?.html)&&out.api!.rewrite?.state!=='network-error'&&!out.api!.error)
   out.api!.error='该条目暂无完整中文正文：上游尚未完成改写，就绪后会自动出现在列表中。';
  await withWorkspaceLock('ingestion',async()=>{
   const current=this.repo.article(a.id),stored=await this.repo.body(a.id);
   if((current&&current.api?.version!==a.api?.version)||(stored?.api?.checkedAt??0)>now)return;
   await this.repo.saveBody(a.id,out);
   if(current?.later??a.later)await this.repo.saveSnapshot(a.id,out);
  });
  return out;
 }
 /** First paint never waits for translation or persistence; the settled result arrives through `done`. */
 open(a:Article,cached:ArticleBody):OpenedBody {
  if(this.trusted(cached,a,Date.now()))return{first:Promise.resolve(cached),done:Promise.resolve(cached)};
  let paint!:(body:ArticleBody)=>void;
  const first=new Promise<ArticleBody>(resolve=>{paint=resolve;});
  const done=this.body(a,cached,paint).then(body=>{paint(body);return body;}).catch(()=>{paint(cached);return cached;});
  // An older but readable cache shows at once while the fresh answer arrives in the background.
  if(cached.api&&(readableText(cached.api.rewrite?.html)||readableText(cached.api.translation?.html)||readableText(cached.html)))paint(cached);
  return{first,done};
 }
}
