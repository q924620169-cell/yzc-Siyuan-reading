import {DeviceRecords, laterThan, localMarker, syncLock, workspaceJSON, writeVerifiedJSON} from '../../../shared/light-sync.js';
import {canonicalUrl, type Article, type ReadingHistory, type RssState} from './model';
import {PreferenceSync} from './preferences-sync';

type Identity = Pick<ReadingHistory, 'articleId'|'sourceId'|'title'|'url'>;
type Later = Identity & {at:number; saved:boolean};
interface Records {
  later?:Record<string,Later>;
  history?:Record<string,ReadingHistory>;
}
type Stamped<T> = T & {at:number; device:string};

function identity(article:Article):Identity {
  return {articleId:article.id, sourceId:article.sourceId, title:article.title, url:article.originalUrl || article.url};
}

function valid(entry:Identity, at:number):boolean {
  return typeof entry.articleId === 'string' && typeof entry.sourceId === 'string' &&
    typeof entry.title === 'string' && typeof entry.url === 'string' && !!canonicalUrl(entry.url) && Number.isFinite(at) && at > 0;
}

export class ReadingSync {
  private readonly deviceRecords:DeviceRecords;
  readonly preferences:PreferenceSync;
  private later = new Map<string,Stamped<Later>>();
  private history:ReadingHistory[] = [];
  constructor(device:string, private readonly signal:AbortSignal) {
    this.deviceRecords = new DeviceRecords('rss', device, signal);
    this.preferences = new PreferenceSync(this.deviceRecords,device,signal);
  }

  async migrate(state:RssState):Promise<void> {
    await syncLock('rss-migration', async () => {
      const marker = localMarker('rss');
      if ((await workspaceJSON(marker, this.signal))?.version === 1) return;
      await this.deviceRecords.update((records:Records) => {
        const later = records.later ??= {};
        const history = records.history ??= {};
        for (const article of state.articles) {
          const entry = identity(article);
          if (article.later && valid(entry, 1) && !Object.hasOwn(later, article.id))
            Object.defineProperty(later, article.id, {value:{...entry, at:1, saved:true}, enumerable:true, writable:true, configurable:true});
        }
        for (const entry of state.history) if (valid(entry, entry.openedAt) && !Object.hasOwn(history, entry.articleId))
          Object.defineProperty(history, entry.articleId, {value:entry, enumerable:true, writable:true, configurable:true});
        return Object.keys(later).length > 0 || Object.keys(history).length > 0;
      });
      await writeVerifiedJSON(marker, {version:1}, this.signal);
    });
  }

  async reload():Promise<void> {
    const later = new Map<string,Stamped<Later>>();
    const history = new Map<string,Stamped<ReadingHistory>>();
    const peers=await this.deviceRecords.all();
    this.preferences.receive(peers);
    for (const {device, records} of peers as {device:string; records:Records}[]) {
      for (const item of Object.values(records.later ?? {})) {
        if (!item || typeof item.saved !== 'boolean' || !valid(item, item.at)) continue;
        const entry = {...item, device};
        if (laterThan(entry, later.get(item.articleId))) later.set(item.articleId, entry);
      }
      for (const item of Object.values(records.history ?? {})) {
        if (!item || !valid(item, item.openedAt)) continue;
        const entry = {...item, at:item.openedAt, device};
        if (laterThan(entry, history.get(item.articleId))) history.set(item.articleId, entry);
      }
    }
    this.later = later;
    this.history = [...history.values()].sort((a,b)=>b.openedAt-a.openedAt || a.articleId.localeCompare(b.articleId))
      .slice(0,20).map(({articleId, openedAt, sourceId, title, url})=>({articleId, openedAt, sourceId, title, url}));
  }

  project(state:RssState):RssState {
    const local = new Set(state.articles.map(article => article.id));
    const remote = new Map<string, Article>();
    const include = (entry:Identity, published:number) => {
      if (local.has(entry.articleId)) return;
      remote.set(entry.articleId, {id:entry.articleId, guid:entry.articleId, sourceId:entry.sourceId,
        title:entry.title, url:entry.url, author:'', published, tags:[], summary:'',
        later:!!this.later.get(entry.articleId)?.saved, contentKind:'summary', remoteOnly:true});
    };
    for (const entry of this.history) include(entry, entry.openedAt);
    for (const entry of this.later.values()) if (entry.saved) include(entry, entry.at);
    return {...state, history:this.history, sharedArticles:[...remote.values()],
      articles:state.articles.map(article => ({...article, later:this.later.get(article.id)?.saved ?? false}))};
  }

  async setLater(article:Article, saved:boolean):Promise<void> {
    const entry = identity(article);
    if (!valid(entry, Date.now())) throw Error('这篇文章没有可同步的原文链接。');
    await this.deviceRecords.update((records:Records) => {
      const at = Math.max(Date.now(), (this.later.get(article.id)?.at ?? 0) + 1, (records.later?.[article.id]?.at ?? 0) + 1);
      records.later = {...records.later, [article.id]:{...entry, at, saved}};
      return true;
    });
    await this.reload();
  }

  async opened(article:Article, openedAt:number):Promise<void> {
    const entry = identity(article);
    if (!valid(entry, openedAt)) return;
    await this.deviceRecords.update((records:Records) => {
      const previous = records.history?.[article.id];
      if (previous && previous.openedAt >= openedAt) return false;
      const next = {...records.history, [article.id]:{...entry, openedAt}};
      records.history = Object.fromEntries(Object.entries(next).sort(([,a],[,b])=>b.openedAt-a.openedAt).slice(0,20));
      return true;
    });
    await this.reload();
  }
}
