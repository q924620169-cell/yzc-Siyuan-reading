import type {Repository} from './storage';
import type {RemoteClient} from './kernel';
import type {ApiSources} from './api-source';
import type {Source} from './model';
import {header} from './kernel';

type Store=Record<string,{data:string;at:number}>;
const HOUR=3600_000,WEEK=7*24*3600_000,MAX_BYTES=96*1024,MAX_ITEMS=300;

/**
 * Native site icons of RSS sources. Each icon is a few kilobytes, so they live in one small local file as
 * data URLs — never in the article image cache, which has a disk budget of its own. The sidebar renders with
 * the fallback document icon first and swaps the site icon in when it arrives.
 */
export class SourceIcons {
  private memory=new Map<string,string>();
  private retry=new Map<string,number>();
  private file?:Promise<Store>;
  private pending=new Map<string,Promise<string|undefined>>();
  private active=0;private waiting:(()=>void)[]=[];
  constructor(private repo:Repository,private remote:RemoteClient,private api:ApiSources){}
  /** At most two icon requests run at a time, so a long source list never opens a burst. */
  private async lane<T>(run:()=>Promise<T>):Promise<T>{
    if(this.active>=2)await new Promise<void>(resolve=>this.waiting.push(resolve));else this.active++;
    try{return await run();}finally{const next=this.waiting.shift();if(next)next();else this.active--;}
  }

  /** The icon service address for a source, or nothing when the source has no identifiable site of its own. */
  async target(source:Source):Promise<string|undefined>{
    let site=source.siteUrl;
    if(!site&&!source.api){try{site=new URL(source.url).origin;}catch{return;}}
    return this.api.icon(source.api?.serviceId,site);
  }
  private load():Promise<Store>{return this.file??=this.repo.io.load('icons.json').then(value=>value&&typeof value==='object'&&!Array.isArray(value)?value as Store:{}).catch(()=>({}));}
  /** Resolves to a data URL, or to nothing when the source has no usable icon. Concurrent asks share one request. */
  async get(source:Source):Promise<string|undefined>{
    const key=await this.target(source);if(!key)return;
    return this.fetch(key);
  }
  private fetch(key:string):Promise<string|undefined>{
    const hit=this.memory.get(key);if(hit)return Promise.resolve(hit);
    const active=this.pending.get(key);if(active)return active;
    const job=(async()=>{
      const store=await this.load(),saved=store[key];
      if(saved?.data.startsWith('data:image/')){this.memory.set(key,saved.data);return saved.data;}
      if((this.retry.get(key)??0)>Date.now())return;
      this.retry.set(key,Date.now()+HOUR);
      const data=await this.lane(async()=>{
        const response=await this.remote.get(key,{},true);
        const mime=header(response,'content-type')?.split(';')[0]?.trim().toLowerCase()??'';
        if(!mime.startsWith('image/')||response.body.length>MAX_BYTES*4/3||!response.body)throw Error('来源图标不可用');
        return `data:${mime};base64,${response.body}`;
      });
      const at=Date.now();
      this.memory.set(key,data);
      const kept=Object.entries(store).filter(([,item])=>at-item.at<WEEK).sort((a,b)=>b[1].at-a[1].at).slice(0,MAX_ITEMS);
      await this.repo.io.save('icons.json',Object.fromEntries([...kept,[key,{data,at}]]));
      return data;
    })().catch(()=>{this.retry.set(key,Date.now()+HOUR);return undefined;}).finally(()=>this.pending.delete(key));
    this.pending.set(key,job);return job;
  }
  /** The browser rejected a stored icon (corrupt or unsupported): drop it and let the next render try again. */
  async invalidate(source:Source):Promise<void>{
    const key=await this.target(source);if(!key)return;
    this.memory.delete(key);this.retry.delete(key);
    const store=await this.load();if(store[key]){delete store[key];await this.repo.io.save('icons.json',store).catch(()=>{});}
  }
}
