import {initialState,readState,normalizeHistory,sourceGroups,setSourceGroups,type RssState,type ArticleBody} from './model';
import type {ReadingSync} from './reading-sync';
import type {ApiServiceConfig} from './api-source';
import type {PreferenceEdit} from './preferences-sync';

export interface DataIO {
  load(name:string):Promise<unknown>;
  save(name:string,data:unknown):Promise<void>;
  remove(name:string):Promise<void>;
}
const localLocks=new Map<string,Promise<unknown>>();
export async function withWorkspaceLock<T>(name:string,run:()=>Promise<T>):Promise<T>{
  if(globalThis.navigator?.locks)return await navigator.locks.request(`yzc-RSS:${name}`,run);
  const job=(localLocks.get(name)??Promise.resolve()).catch(()=>{}).then(run);
  localLocks.set(name,job);
  try{return await job;}finally{if(localLocks.get(name)===job)localLocks.delete(name);}
}
/** Commit a complete snapshot before publishing it. A failed write never looks saved. */
export class Repository {
  private value=initialState();
  private queue:Promise<unknown>=Promise.resolve();
  private listeners=new Set<()=>void>();
  private closed=false;
  private migrated=false;
  private services:ApiServiceConfig[]=[];
  constructor(readonly io:DataIO, private readonly shared?:ReadingSync){}
  get state():RssState{return this.value;}
  article(id:string){return this.value.articles.find(a=>a.id===id)??this.value.sharedArticles?.find(a=>a.id===id);}
  async load():Promise<void>{
    await this.queue;
    await withWorkspaceLock('state',async()=>{
      const state=await this.readCompatible();
      if(this.shared){
        this.services=await this.readServices();
        if(!this.migrated){
          try{const value=globalThis.localStorage?.getItem('rss-tree-icons');if(value&&state.settings.treeIcons===undefined)state.settings.treeIcons=value!=='off';}catch{}
          await this.shared.migrate(state);await this.shared.preferences.migrate(state,this.services);this.migrated=true;
        }
        await this.shared.reload();
      }
      this.value=this.project(state);
    });
  }
  async reload():Promise<void>{await this.load();if(!this.closed)this.listeners.forEach(cb=>cb());}
  private async readCompatible():Promise<RssState>{
    const raw=await this.io.load('state.json');
    const next=readState(raw);
    if((raw as {version?:number})?.version===1){
      if(!await this.io.load('state-v1-backup.json'))await this.io.save('state-v1-backup.json',raw);
      await this.io.save('state.json',next);
    }
    if((raw as RssState|undefined)?.version===2&&(raw as RssState).sources.some(s=>s.groups===undefined)){
      if(!await this.io.load('state-single-group-backup.json'))await this.io.save('state-single-group-backup.json',raw);
      await this.io.save('state.json',next);
    }
    return next;
  }
  subscribe(cb:()=>void):()=>void{this.listeners.add(cb);return()=>this.listeners.delete(cb);}
  private project(state:RssState):RssState{
    return this.shared?.preferences.project(this.shared.project(state),this.services)??state;
  }
  private async readServices():Promise<ApiServiceConfig[]>{
    const list=await this.io.load('api-services.json') as (ApiServiceConfig&{hot?:unknown})[]|undefined;
    return (list??[]).map(({hot:_retired,...service})=>service);
  }
  async apiServices():Promise<ApiServiceConfig[]>{return this.shared?.preferences.services(this.services)??await this.readServices();}
  async changeApiServices(edit:(current:ApiServiceConfig[])=>ApiServiceConfig[]):Promise<void>{
    await withWorkspaceLock('state',async()=>{
      const raw=await this.readServices();await this.shared?.reload();
      const previous=this.shared?.preferences.services(raw)??raw,next=edit(previous);
      await this.shared?.preferences.changeServices(previous,next);
      await this.io.save('api-services.json',next);this.services=next;
    });
  }
  update(edit:(s:RssState)=>void,options:PreferenceEdit={}):Promise<void>{
    const job=this.queue.then(()=>withWorkspaceLock('state',async()=>{
      if(this.closed)throw new Error('RSS 已关闭。');
      const raw=await this.readCompatible(),latest=this.shared?.preferences.project(raw,this.services)??raw;
      const next=structuredClone(latest);edit(next);
      next.sources.forEach(s=>setSourceGroups(s,sourceGroups(s)));
      next.history=normalizeHistory(next.history,next.articles);
      await this.shared?.preferences.change(latest,next,this.services,options);
      await this.io.save('state.json',next);
      this.value=this.project(next);this.listeners.forEach(cb=>cb());
    }));
    this.queue=job.catch(()=>{});return job;
  }
  async body(id:string):Promise<ArticleBody|undefined>{
    const data=await this.io.load(`body-${id}.json`) as ArticleBody|undefined;
    return data && typeof data.html==='string'?data:undefined;
  }
  async recordOpened(id:string,openedAt=Date.now()):Promise<void>{
    if(this.shared){
      const article=this.article(id);
      if(article){await this.shared.opened(article,openedAt);await this.reload();}
      return;
    }
    await this.update(s=>{const a=s.articles.find(a=>a.id===id);if(!a)return;s.history=[{articleId:id,openedAt,sourceId:a.sourceId,title:a.title,url:a.url},...s.history.filter(h=>h.articleId!==id)];});
  }
  async setLater(id:string,saved:boolean,kind?:ArticleBody['kind']):Promise<void>{
    const article=this.article(id);
    if(!article)return;
    await this.shared?.setLater(article,saved);
    if(article.remoteOnly){await this.reload();return;}
    await this.update(state=>{
      const local=state.articles.find(a=>a.id===id);
      if(local){local.later=saved;local.savedKind=kind;}
    });
  }
  saveBody(id:string,body:ArticleBody):Promise<void>{return this.io.save(`body-${id}.json`,body);}
  async savedBody(id:string):Promise<ArticleBody|undefined>{return await this.io.load(`saved-${id}.json`) as ArticleBody|undefined;}
  saveSnapshot(id:string,body:ArticleBody):Promise<void>{return this.io.save(`saved-${id}.json`,body);}
  async removeBody(id:string):Promise<void>{await this.io.remove(`body-${id}.json`);await this.io.remove(`saved-${id}.json`);await this.io.remove(`translation-${id}.json`);}
  async settled():Promise<void>{await this.queue;}
  dispose():void{this.closed=true;this.listeners.clear();}
}
