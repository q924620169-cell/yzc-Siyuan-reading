import type {Repository} from './storage';
import {canonicalUrl,digest,type CacheEntry} from './model';
import {header,removeFile,type Kernel,type RemoteClient} from './kernel';

export function evictions(entries:Record<string,CacheEntry>,limit:number,now=Date.now()):string[]{
  let bytes=Object.values(entries).reduce((sum,x)=>sum+x.bytes,0);const out:string[]=[];
  for(const [key,item] of Object.entries(entries).sort((a,b)=>a[1].used-b[1].used))if(bytes>limit||now-item.used>30*86400_000){out.push(key);bytes-=item.bytes;}
  return out;
}
const ROOT='/data/storage/petal/yzc-Siyuan-reading/rss/images/';
const LEGACY_ROOTS=[
  '/data/storage/petal/yzc-INL/rss/images/',
  '/data/storage/petal/yzc-RSS/rss/images/',
];
function cachePath(value:string):string {
  const root=[ROOT,...LEGACY_ROOTS].find(prefix=>value.startsWith(prefix));
  const name=root&&value.slice(root.length);
  if(!name||!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(name))throw Error('缓存路径无效，未删除文件。');
  return ROOT+name;
}
interface Job {fallback:boolean;priority:boolean;run:()=>void}
const MIME:Record<string,string>={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/avif':'avif'};
const MAX_IMAGE=8*1024*1024;
/** Hosts that refused a direct browser request (no CORS) go straight to the kernel proxy for a while. */
const DIRECT_RETRY=10*60000;
export class ImageCache {
  private queue:Promise<unknown>=Promise.resolve();
  private objects=new Map<string,{src:string;bytes:number;key:string}>();
  private pending=new Map<string,Promise<string|undefined>>();
  private requests=new Map<string,AbortController>();
  private failures=new Map<string,{until:number;attempts:number}>();
  private jobs:Job[]=[];
  private active=0;private normalActive=0;private closed=false;private generation=0;
  private queuedBytes=0;private queuedWrites=0;
  private touched=new Set<string>();private touchTimer?:ReturnType<typeof setTimeout>;
  private index=new Map<string,CacheEntry>();private indexTimer?:ReturnType<typeof setTimeout>;
  private corsBlocked=new Map<string,number>();
  private foreground=new Set<string>();
  trace?:(event:Record<string,unknown>)=>void;
  constructor(private repo:Repository,private remote:RemoteClient,private api:Kernel,private signal:AbortSignal){}
  private log(event:string,data:Record<string,unknown>={}):void{this.trace?.({event,t:performance.now(),at:Date.now(),...data});}
  private serial<T>(run:()=>Promise<T>):Promise<T>{const p=this.queue.then(run);this.queue=p.catch(()=>{});return p;}
  private network<T>(run:()=>Promise<T>,job:Pick<Job,'fallback'|'priority'>):Promise<T>{
    return new Promise((resolve,reject)=>{this.jobs.push({...job,run:()=>{
      this.active++;if(!job.fallback)this.normalActive++;
      void run().then(resolve,reject).finally(()=>{this.active--;if(!job.fallback)this.normalActive--;this.drain();});
    }});this.drain();});
  }
  private drain():void{
    while(this.active<3){
      // Images of the article being read go first; one slot stays reserved for a visible image's declared alternate.
      let i=this.jobs.findIndex(j=>j.priority);if(i<0)i=this.jobs.findIndex(j=>j.fallback);if(i<0&&this.normalActive<2)i=this.jobs.findIndex(j=>!j.fallback);
      if(i<0)return;this.jobs.splice(i,1)[0].run();
    }
  }
  /** `priority` marks images of the article currently being read; they are cancelled once that article is left. */
  get(url:string,fallback=false,priority=false):Promise<string|undefined>{
    if(this.closed)return Promise.resolve(undefined);
    const object=this.objects.get(url);
    if(object){this.objects.delete(url);this.objects.set(url,object);this.log('memoryHit',{url});this.touch(object.key);this.trimObjects(url);return Promise.resolve(object.src);}
    const active=this.pending.get(url);if(active){this.log('pendingHit',{url});return active;}
    if((this.failures.get(url)?.until??0)>Date.now()){this.log('cooldown',{url});return Promise.resolve(undefined);}
    const controller=new AbortController();this.requests.set(url,controller);if(priority)this.foreground.add(url);
    const job=this.fetchImage(url,fallback,priority,controller.signal).catch(error=>{
      if(controller.signal.aborted){this.log('cancelled',{url});return undefined;}
      this.failed(url,error);return undefined;
    }).finally(()=>{this.pending.delete(url);this.foreground.delete(url);if(this.requests.get(url)===controller)this.requests.delete(url);});
    this.pending.set(url,job);return job;
  }
  private ready(url:string,key:string,blob:Blob):string|undefined{
    if(this.closed)return;
    const src=URL.createObjectURL(blob);this.objects.set(url,{src,bytes:blob.size,key});this.failures.delete(url);
    this.log('ready',{url,bytes:blob.size});this.trimObjects(url);return src;
  }
  /** Recency is merged into one index write, so a page of images no longer rewrites state.json once each. */
  private touch(key:string):void{
    const item=this.repo.state.cache[key];if(!item||Date.now()-item.used<60_000||this.touched.has(key))return;
    this.touched.add(key);this.touchTimer??=setTimeout(()=>this.flushTouches(),2000);
  }
  private flushTouches():void{clearTimeout(this.touchTimer);this.touchTimer=undefined;if(!this.touched.size)return;const keys=[...this.touched];this.touched.clear();
    void this.serial(()=>this.repo.update(s=>{const now=Date.now();for(const key of keys)if(s.cache[key])s.cache[key].used=now;})).catch(()=>{});}
  private remember(key:string,entry:CacheEntry):void{
    this.index.set(key,entry);this.indexTimer??=setTimeout(()=>this.flushIndex(),400);
  }
  private flushIndex():void{
    clearTimeout(this.indexTimer);this.indexTimer=undefined;if(!this.index.size)return;
    const batch=[...this.index];this.index.clear();
    void this.serial(async()=>{
      await this.repo.update(s=>{for(const [key,entry] of batch)if(!s.cache[key])s.cache[key]=entry;});
      await this.trimNow();
    }).catch(error=>this.log('writeError',{error:String(error)}));
  }
  private trimObjects(protect?:string):void{
    let bytes=[...this.objects.values()].reduce((n,x)=>n+x.bytes,0);
    const displayed=new Set([...document.querySelectorAll<HTMLImageElement>('.rss-tab img')].map(e=>e.src));
    for(const [url,item] of this.objects){
      if(this.objects.size<=128&&bytes<=64*1024*1024)break;
      if(url===protect||displayed.has(item.src))continue;
      URL.revokeObjectURL(item.src);this.objects.delete(url);bytes-=item.bytes;
    }
  }
  cancel(url:string):void{this.requests.get(url)?.abort();}
  /** Leaving the reader stops its remaining image requests and releases blobs no longer on screen. */
  releaseReader():void{for(const url of this.foreground)this.requests.get(url)?.abort();this.foreground.clear();this.trimObjects();}
  /** Ordinary reading lets the browser load cross-origin images without requiring CORS. */
  async display(img:HTMLImageElement,source:string,signal:AbortSignal,priority=false):Promise<boolean>{
    const url=canonicalUrl(source);if(!url||this.closed||signal.aborted)return false;
    const request=AbortSignal.any([signal,this.signal]);
    const key=await digest(url),object=this.objects.get(url),cached=object?.src??await this.disk(url,key,request);
    if(object)this.touch(object.key);
    img.referrerPolicy='no-referrer';img.decoding='async';img.loading='eager';
    if(cached&&await this.imageElement(img,cached,request))return true;
    const loaded=await this.network(async()=>{
      if(request.aborted||this.closed)return false;
      const start=performance.now(),ok=await this.imageElement(img,url,request);
      this.log('nativeImage',{url,ok,ms:performance.now()-start});return ok;
    },{fallback:false,priority});
    if(loaded||request.aborted||this.closed)return loaded;
    if((this.failures.get(url)?.until??0)>Date.now())return false;
    try{
      const src=await this.fetchImage(url,true,priority,request,true);
      return !!src&&await this.imageElement(img,src,request);
    }catch(error){if(!request.aborted)this.failed(url,error);return false;}
  }
  private imageElement(img:HTMLImageElement,src:string,signal:AbortSignal):Promise<boolean>{
    if(signal.aborted)return Promise.resolve(false);
    return new Promise(resolve=>{
      const done=(ok:boolean)=>{
        clearTimeout(timer);img.removeEventListener('load',load);img.removeEventListener('error',abort);signal.removeEventListener('abort',abort);
        if(!ok)img.removeAttribute('src');resolve(ok);
      };
      const load=()=>done(img.naturalWidth>0),abort=()=>done(false),timer=setTimeout(abort,3500);
      img.addEventListener('load',load);img.addEventListener('error',abort);signal.addEventListener('abort',abort,{once:true});img.src=src;
    });
  }
  private failed(url:string,error:unknown):void{
    const attempts=(this.failures.get(url)?.attempts??0)+1;
    this.failures.set(url,{attempts,until:Date.now()+Math.min(300_000,30_000*2**Math.min(attempts-1,4))});
    if(this.failures.size>256)this.failures.delete(this.failures.keys().next().value!);
    this.log('imageError',{url,error:String(error)});
  }
  private async disk(url:string,key:string,signal:AbortSignal):Promise<string|undefined>{
    const existing=this.repo.state.cache[key];
    if(existing){
      try{
        const start=performance.now();
        const response=await fetch('/api/file/getFile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:cachePath(existing.path)}),signal});
        if(response.ok&&response.headers.get('content-type')?.startsWith('image/')){
          const blob=await response.blob();if(signal.aborted)return;if(blob.size){
            // The bytes were validated when cached; the <img> decodes once, natively.
            this.log('diskHit',{url,ms:performance.now()-start});this.touch(key);return this.ready(url,key,blob);
          }
        }
      }catch(error){if(signal.aborted)return;}
      this.log('diskMissing',{url});
      void this.serial(()=>this.repo.update(s=>{delete s.cache[key];})).catch(()=>{});
    }
  }
  private async fetchImage(url:string,fallback:boolean,priority:boolean,requestSignal:AbortSignal,proxyOnly=false):Promise<string|undefined>{
    if(!canonicalUrl(url))throw Error('图片地址无效');
    const generation=this.generation,key=await digest(url);
    if(!proxyOnly){const cached=await this.disk(url,key,requestSignal);if(cached)return cached;}
    const budget=this.repo.state.settings.cacheMB*1024*1024,limit=budget||MAX_IMAGE;
    const {blob,mime}=await this.network(async()=>{
      requestSignal.throwIfAborted();if(this.closed)throw Error('RSS 已关闭');
      const start=performance.now();
      const direct=proxyOnly?undefined:await this.direct(url,limit,requestSignal);
      if(direct){this.log('networkEnd',{url,ms:performance.now()-start,via:'browser'});return direct;}
      this.log('networkStart',{url});
      const r=await this.remote.get(url,{},true,requestSignal);this.log('networkEnd',{url,ms:performance.now()-start,via:'kernel',status:r.status,finalUrl:r.url});
      const type=header(r,'content-type')?.split(';')[0]?.toLowerCase()??'';
      if(!MIME[type])throw Error('图片类型不受支持');
      const bytes=Uint8Array.from(atob(r.body),c=>c.charCodeAt(0));
      if(bytes.byteLength>MAX_IMAGE||bytes.byteLength>limit)throw Error('图片超过缓存容量');
      return {blob:new Blob([bytes],{type}),mime:type};
    },{fallback,priority});
    const start=performance.now();this.log('decodeStart',{url});
    const bitmap=await createImageBitmap(blob);
    const accepted=bitmap.width>=120&&bitmap.height>=70&&bitmap.width/bitmap.height<=4&&bitmap.height/bitmap.width<=4;
    bitmap.close();this.log('decodeEnd',{url,ms:performance.now()-start});if(!accepted)throw Error('图片尺寸不合适');
    requestSignal.throwIfAborted();
    const src=this.ready(url,key,blob);
    // Display does not wait for file IO, index serialization or eviction. Buffers remain bounded.
    if(budget&&generation===this.generation&&this.queuedBytes+blob.size<=32*1024*1024&&this.queuedWrites<16){
      this.queuedBytes+=blob.size;this.queuedWrites++;
      void this.serial(async()=>{
        if(this.closed||generation!==this.generation)return;
        const began=performance.now(),path=`${ROOT}${key}.${MIME[mime]}`;
        const form=new FormData();form.append('path',path);form.append('file',blob,`${key}.${MIME[mime]}`);
        const saved=await fetch('/api/file/putFile',{method:'POST',body:form,signal:this.signal}).then(r=>r.json());
        if(saved.code!==0)throw Error(saved.msg||'图片缓存写入失败');
        this.remember(key,{path,bytes:blob.size,url,used:Date.now()});
        this.log('writeEnd',{url,ms:performance.now()-began});
      }).catch(error=>this.log('writeError',{url,error:String(error)})).finally(()=>{this.queuedBytes-=blob.size;this.queuedWrites--;});
    }
    return src;
  }
  /**
   * Ask the browser first: no kernel hop, no Base64, browser HTTP cache and HTTP/2 apply. The same size and type
   * limits hold. Hosts without CORS answers are remembered and use the kernel proxy straight away next time.
   */
  private async direct(url:string,limit:number,signal:AbortSignal):Promise<{blob:Blob;mime:string}|undefined>{
    let host:string;try{host=new URL(url).host;}catch{return;}
    if((this.corsBlocked.get(host)??0)>Date.now())return;
    const controller=new AbortController(),abort=()=>controller.abort(),timer=setTimeout(abort,6000);
    signal.addEventListener('abort',abort,{once:true});
    try{
      const response=await fetch(url,{mode:'cors',referrerPolicy:'no-referrer',credentials:'omit',signal:controller.signal});
      const mime=(response.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
      if(!response.ok||!MIME[mime])return;
      if(Number(response.headers.get('content-length')??0)>Math.min(MAX_IMAGE,limit))return;
      const blob=await response.blob();
      if(!blob.size||blob.size>MAX_IMAGE||blob.size>limit)return;
      return {blob,mime};
    }catch(error){if(signal.aborted)throw error;this.corsBlocked.set(host,Date.now()+DIRECT_RETRY);return;}
    finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  }
  /** Every pending image is written and indexed before this resolves, so nothing already on disk is left unregistered. */
  private async settle():Promise<void>{await Promise.all([...this.pending.values()]);await this.queue;this.flushTouches();this.flushIndex();await this.queue;}
  settled():Promise<void>{return this.settle();}
  flush():Promise<void>{return this.settle();}
  trim():Promise<void>{this.flushIndex();return this.serial(()=>this.trimNow());}
  private async trimNow(all=false):Promise<void>{
    const keys=all?Object.keys(this.repo.state.cache):evictions(this.repo.state.cache,this.repo.state.settings.cacheMB*1024*1024);
    for(const key of keys){
      const item=this.repo.state.cache[key];if(!item)continue;
      const path=cachePath(item.path);
      await removeFile(this.api,path);await this.repo.update(s=>{delete s.cache[key];});
    }
    // Active <img> elements keep their Blob URL until the view releases them or unload.
    this.trimObjects();
  }
  clear():Promise<void>{this.generation++;this.failures.clear();this.index.clear();return this.serial(()=>this.trimNow(true));}
  dispose():void{this.closed=true;this.generation++;clearTimeout(this.touchTimer);clearTimeout(this.indexTimer);this.requests.forEach(c=>c.abort());this.objects.forEach(x=>URL.revokeObjectURL(x.src));this.objects.clear();this.drain();}
}
