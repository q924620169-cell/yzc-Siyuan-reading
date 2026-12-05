import {laterThan,localMarker,syncLock,workspaceJSON,writeVerifiedJSON,type DeviceRecords} from '../../../shared/light-sync.js';
import {canonicalUrl,sourceGroups,setSourceGroups,type Article,type RssState,type Source} from './model';
import type {ApiServiceConfig,Endpoint} from './api-source';

type Entry={at:number;value:unknown};
type Peer={device:string;records:{preferences?:Record<string,Entry>}};
type Snapshot=Map<string,unknown>;
export type PreferenceEdit={articleTags?:boolean;renameTag?:readonly [string,string];ingesting?:boolean};
const key=(...parts:string[])=>JSON.stringify(parts);
const slot=(id:string):string[]=>JSON.parse(id);
const secret=(name:string)=>/^(?:key|user|username|password|pass|code|sig|signature|session|jwt|bearer|auth|authorization|cookie|token|clientid|clientsecret|apikey|accesstoken|accesskey|refreshtoken|xapikey|xamz.*|xgoog.*|.*credential.*)$/i.test(name.replace(/[^a-z0-9]/gi,''));
function publicUrl(value:string,base?:string):string {
  if(typeof value!=='string')return '';
  const url=canonicalUrl(value,base);if(!url)return '';
  const parsed=new URL(url);
  return [...parsed.searchParams.keys()].some(secret)||/(?:^|\/)(?:apikey|access_token|token|secret|signature)\/[^/]+/i.test(parsed.pathname)?'':url;
}
const sourceKey=(s:Source)=>s.api?key('api',s.api.serviceId,s.api.sourceKey):publicUrl(s.url);
const articleKey=(a:Article)=>publicUrl(a.canonicalUrl||a.originalUrl||a.url)||(!a.api?undefined:key('api',a.api.serviceId,a.api.entryId));
const fields=<T extends object,K extends keyof T>(value:T|undefined,names:readonly K[]):Pick<T,K>|undefined=>value&&Object.fromEntries(names.filter(name=>['string','boolean','number'].includes(typeof value[name])).map(name=>[name,value[name]])) as Pick<T,K>;

function publicService(c:ApiServiceConfig):ApiServiceConfig|undefined {
  const base=publicUrl(c.baseUrl);if(!base||!c.fields||!c.list?.path||!c.id||!c.name)return;
  const safePath=(path:string)=>typeof path==='string'&&!!publicUrl(path.replace(/\{\w+\}/g,'slot'),base);
  const endpoints=[c.list,c.directory,c.detail,c.rewrite,c.translation,c.icon];
  if(endpoints.some(ep=>ep&&!safePath(ep.path))||Object.entries(c.params??{}).some(([name,value])=>secret(name)||typeof value!=='string'||/^\s*(?:bearer|basic)\s+/i.test(value)))return;
  const endpoint=(ep:Endpoint|undefined):Endpoint|undefined=>ep&&({...fields(ep,['path','items','body','title','status','stale','format','blocks','blockHtml','blockText'])!,asset:fields(ep.asset,['body','title','status','stale','reason','format'])});
  return {id:c.id,name:c.name,baseUrl:base,requiresAuth:c.requiresAuth===true,list:endpoint(c.list)!,
    fields:fields(c.fields,['id','title','url','author','published','summary','body','cover','titleZh','summaryZh','version','rewriteReady','translationReady'])!,
    directory:endpoint(c.directory),detail:endpoint(c.detail),rewrite:endpoint(c.rewrite),translation:endpoint(c.translation),
    directoryFields:fields(c.directoryFields,['id','name','category','platform','siteUrl','autoRewrite']),
    pagination:fields(c.pagination,['mode','param','sizeParam','size','next','hasMore','maxPages','start']),params:c.params,
    icon:c.icon?{...fields(c.icon,['path','domainParam','sizeParam','size'])!,skipHosts:c.icon.skipHosts?.filter(x=>typeof x==='string')}:c.icon};
}

function sharedSource(s:Source,privateServices:Set<string>):Source|undefined {
  const url=publicUrl(s.url);
  if(!url||(s.api&&(privateServices.has(s.api.serviceId)||(s.api.listUrl&&!publicUrl(s.api.listUrl,url)))))return;
  return {id:s.id,url,title:s.title,group:'',groups:[],tags:[],type:s.type,siteUrl:publicUrl(s.siteUrl??'')||undefined,
    api:fields(s.api,['serviceId','sourceKey','category','platform','listUrl','autoRewrite'])};
}

function configSnapshot(services:ApiServiceConfig[]):Snapshot {
  const result:Snapshot=new Map();
  for(const config of services){const safe=publicService(config);if(safe)result.set(key('service',safe.id),safe);}
  return result;
}

function snapshot(state:RssState,services:ApiServiceConfig[],options:PreferenceEdit={},migration=false):Snapshot {
  const map:Snapshot=new Map(),privateServices=new Set(services.filter(c=>!publicService(c)).map(c=>c.id)),order:string[]=[];
  for(const s of state.sources){
    const id=sourceKey(s),base=sharedSource(s,privateServices);if(!id||!base)continue;
    const presence=key('source',id);
    if(!map.has(presence)){map.set(presence,base);map.set(key('title',id),s.title);map.set(key('paused',id),!!s.paused);order.push(id);}
    for(const group of sourceGroups(s))map.set(key('sourceGroup',id,group),true);
    for(const tag of s.tags)map.set(key('sourceTag',id,tag),true);
  }
  if(order.length)map.set(key('order','sources'),order);
  if(state.groups.length)map.set(key('order','groups'),state.groups);
  const categories=new Set(migration?state.articles.filter(a=>!a.api).flatMap(a=>a.tags):[]);
  const personal=new Set(migration?[...state.sources.flatMap(s=>s.tags),...state.articles.flatMap(a=>a.personalTags??(a.api?a.tags:[]))]:[]);
  const tags=state.tags.filter(tag=>!categories.has(tag)||personal.has(tag));
  if(tags.length)map.set(key('order','tags'),tags);
  for(const group of state.groups)map.set(key('group',group),true);
  for(const tag of tags)map.set(key('tag',tag),true);
  if(state.settings.treeIcons!==undefined)map.set(key('view','treeIcons'),state.settings.treeIcons);
  if(migration||options.articleTags||options.renameTag)for(const a of state.articles){
    const id=articleKey(a);if(!id)continue;
    const tags=migration?(a.personalTags??(a.api?a.tags:[])):a.personalTags??[];
    for(const tag of tags)map.set(key('articleTag',id,tag),true);
  }
  return map;
}

export class PreferenceSync {
  private entries=new Map<string,Entry&{device:string}>();
  private relations=new Map<string,Set<string>>();
  constructor(private readonly records:DeviceRecords,private readonly device:string,private readonly signal:AbortSignal){}

  receive(peers:Peer[]):void {
    const entries=new Map<string,Entry&{device:string}>();
    for(const {device,records} of peers)for(const [id,item] of Object.entries(records.preferences??{})){
      if(!item||!Number.isSafeInteger(item.at)||item.at<1)continue;
      try{if(!Array.isArray(slot(id))||!slot(id).every(x=>typeof x==='string'))continue;}catch{continue;}
      const entry={...item,device};if(laterThan(entry,entries.get(id)))entries.set(id,entry);
    }
    this.entries=entries;this.indexRelations();
  }
  private indexRelations():void {
    this.relations=new Map();
    for(const [id,entry] of this.entries){const [kind,owner,tag]=slot(id);if(kind!=='articleTag'||entry.value!==true||!this.active('tag',tag))continue;
      const tags=this.relations.get(owner)??new Set<string>();tags.add(tag);this.relations.set(owner,tags);}
  }
  private active(kind:string,name:string):boolean{return this.entries.get(key(kind,name))?.value!==null;}

  async migrate(state:RssState,services:ApiServiceConfig[]):Promise<void> {
    await syncLock('rss-preferences-migration',async()=>{
      const marker=localMarker('rss-preferences');if((await workspaceJSON(marker,this.signal))?.version===1)return;
      const seed=new Map([...snapshot(state,services,{},true),...configSnapshot(services)]);
      await this.records.update((records:Peer['records'])=>{
        const prefs:Record<string,Entry>=records.preferences??={};let changed=false;
        for(const [id,value] of seed)if(!Object.hasOwn(prefs,id)){prefs[id]={value,at:1};changed=true;}
        return changed;
      });
      await writeVerifiedJSON(marker,{version:1},this.signal);
    });
  }
  private async publish(changes:Snapshot):Promise<void> {
    if(!changes.size)return;
    const own:Peer=await this.records.update((records:Peer['records'])=>{
      const prefs:Record<string,Entry>=records.preferences??={};
      for(const [id,value] of changes)prefs[id]={value,at:Math.max(Date.now(),(prefs[id]?.at??0)+1,(this.entries.get(id)?.at??0)+1)};
      return true;
    });
    for(const [id,item] of Object.entries(own.records.preferences??{})){
      const entry={...item,device:this.device};if(laterThan(entry,this.entries.get(id)))this.entries.set(id,entry);
    }
    this.indexRelations();
  }
  private diff(before:Snapshot,after:Snapshot):Snapshot {
    const changes:Snapshot=new Map();
    for(const [id,value] of after){
      // Existing source metadata is stable. Refresh-derived data stays with the device.
      if(before.has(id)&&slot(id)[0]==='source')continue;
      if(JSON.stringify(before.get(id))!==JSON.stringify(value))changes.set(id,value);
    }
    for(const id of before.keys())if(!after.has(id))changes.set(id,null);
    return changes;
  }
  async change(before:RssState,after:RssState,services:ApiServiceConfig[],options:PreferenceEdit):Promise<void> {
    const changes=this.diff(snapshot(before,services,options),snapshot(after,services,options));
    if(options.ingesting)for(const [id] of changes){const [kind,name]=slot(id);if(kind==='tag'||kind==='order'&&name==='tags')changes.delete(id);}
    if(options.renameTag){const [from,to]=options.renameTag;
      for(const [id,tags] of this.relations)if(tags.has(from)){changes.set(key('articleTag',id,from),null);changes.set(key('articleTag',id,to),true);}
    }
    for(const [id,value] of changes){
      const [kind,name,member]=slot(id);
      if(value===true&&(kind==='sourceTag'||kind==='articleTag')&&!this.entries.has(key('tag',member)))changes.set(key('tag',member),true);
      if(kind==='tag'&&value===null)for(const [article,tags] of this.relations)if(tags.has(name))changes.set(key('articleTag',article,name),null);
    }
    const tagOrder=key('order','tags');
    if(changes.has(tagOrder))changes.set(tagOrder,after.tags.filter(tag=>(changes.has(key('tag',tag))?changes.get(key('tag',tag)):this.entries.get(key('tag',tag))?.value)===true));
    await this.publish(changes);
  }
  async changeServices(before:ApiServiceConfig[],after:ApiServiceConfig[]):Promise<void>{await this.publish(this.diff(configSnapshot(before),configSnapshot(after)));}

  services(local:ApiServiceConfig[]):ApiServiceConfig[] {
    const result=new Map(local.map(c=>[c.id,c]));
    for(const [id,{value}] of this.entries){const [kind,name]=slot(id);if(kind!=='service')continue;
      const existing=result.get(name);if(existing&&!publicService(existing))continue;
      if(value===null)result.delete(name);
      else if(typeof value==='object'&&value&&(value as ApiServiceConfig).id===name){const safe=publicService(value as ApiServiceConfig);if(safe)result.set(name,safe);}
    }
    return [...result.values()];
  }
  project(state:RssState,services:ApiServiceConfig[]):RssState {
    const privateServices=new Set(services.filter(c=>!publicService(c)).map(c=>c.id));
    const sources=new Map<string,Source>(),aliases=new Map<string,string>();
    const groups=new Set(state.groups),tags=new Set(state.tags),memberships=new Map<string,{groups:string[];tags:string[]}>();
    const localOnly:Source[]=[];
    for(const source of state.sources){const id=sourceKey(source);
      if(!id||!sharedSource(source,privateServices)){localOnly.push(source);continue;}
      const existing=sources.get(id);if(existing){aliases.set(source.id,existing.id);continue;}sources.set(id,source);
    }
    for(const [id,{value}] of this.entries){const [kind,name,member]=slot(id);
      if(kind==='group'||kind==='tag'){const set=kind==='group'?groups:tags;if(value===true)set.add(name);else if(value===null)set.delete(name);}
      if((kind==='sourceGroup'||kind==='sourceTag')&&value===true){const row=memberships.get(name)??{groups:[],tags:[]};row[kind==='sourceGroup'?'groups':'tags'].push(member);memberships.set(name,row);}
      if(kind!=='source')continue;
      if(value===null){sources.delete(name);continue;}
      const incoming=value as Source;
      if(!incoming||typeof incoming.id!=='string'||typeof incoming.url!=='string'||typeof incoming.title!=='string'||sourceKey(incoming)!==name)continue;
      const remote=sharedSource(incoming,privateServices);if(!remote)continue;
      const prev=sources.get(name),localApi=prev?.api;
      sources.set(name,{...prev,...remote,id:prev?.id??remote.id,siteUrl:prev?.siteUrl??remote.siteUrl,
        api:remote.api?{...remote.api,...localApi}:undefined});
    }
    const order=(name:string,values:Iterable<string>)=>{
      const list=this.entries.get(key('order',name))?.value,remaining=new Set(values);
      return [...(Array.isArray(list)?list.filter((item:string)=>remaining.delete(item)):[]),...remaining];
    };
    for(const [id,row] of memberships)if(sources.has(id)){
      for(const group of row.groups)if(this.active('group',group))groups.add(group);
      for(const tag of row.tags)if(this.active('tag',tag))tags.add(tag);
    }
    const orderedGroups=order('groups',groups),orderedTags=order('tags',tags);
    const resolved=order('sources',sources.keys()).map(id=>{
      const prev=sources.get(id)!,entry=this.entries.get(key('source',id));
      if(!entry)return prev;
      const title=this.entries.get(key('title',id))?.value,paused=this.entries.get(key('paused',id))?.value,row=memberships.get(id);
      const source={...prev,title:typeof title==='string'?title:prev.title,paused:typeof paused==='boolean'?paused:prev.paused,tags:row?.tags.filter(tag=>tags.has(tag))??[]};
      setSourceGroups(source,orderedGroups.filter(group=>row?.groups.includes(group)));return source;
    });
    const article=(a:Article):Article=>{
      const id=articleKey(a),personal=id?this.relations.get(id):undefined,previous=new Set(a.personalTags??(a.api?a.tags:[]));
      const sourceId=aliases.get(a.sourceId)??a.sourceId;
      const sourceIds=aliases.size?a.sourceIds?.map(id=>aliases.get(id)??id):a.sourceIds;
      const records=aliases.size?a.records?.map(row=>({...row,sourceId:aliases.get(row.sourceId)??row.sourceId})):a.records;
      const activeTags=a.tags.filter(tag=>this.active('tag',tag)&&(!previous.has(tag)||!id||!this.entries.has(key('articleTag',id,tag))));
      return {...a,sourceId,sourceIds,records,tags:[...new Set([...activeTags,...(personal??[])])],personalTags:personal?[...personal]:a.personalTags?.filter(tag=>activeTags.includes(tag))};
    };
    const treeIcons=this.entries.get(key('view','treeIcons'))?.value;
    return {...state,sources:[...resolved,...localOnly],groups:orderedGroups,tags:orderedTags,articles:state.articles.map(article),
      sharedArticles:state.sharedArticles?.map(article),settings:{...state.settings,treeIcons:typeof treeIcons==='boolean'?treeIcons:state.settings.treeIcons}};
  }
}
