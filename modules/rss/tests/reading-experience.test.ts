import './environment';import test from 'node:test';import assert from 'node:assert/strict';
import {ApiSources,qmreader} from '../src/api-source';import {Repository} from '../src/storage';import {RssService} from '../src/service';
import {RemoteClient} from '../src/kernel';import {SourceIcons} from '../src/icons';
import {currentSettings,initialState,type Article,type Source} from '../src/model';
import {displaySummary} from '../src/content';

function memory(){const files=new Map<string,unknown>();const io={load:async(k:string)=>structuredClone(files.get(k)),save:async(k:string,v:unknown)=>{files.set(k,structuredClone(v));},remove:async(k:string)=>{files.delete(k);}};return{files,io,repo:new Repository(io)};}
function setup(respond:(url:URL)=>unknown){const m=memory(),requests:string[]=[];
  const remote=new RemoteClient(async<T>(_p:string,b:Record<string,unknown>)=>{const url=new URL(b.url as string);requests.push(url.pathname+url.search);const r=respond(url) as {status?:number;body:string;headers?:Record<string,string[]>};return{status:r?.status??200,headers:r?.headers??{},body:r.body} as T;});
  const api=new ApiSources(m.repo,remote);return{...m,remote,requests,api,rss:new RssService(m.repo,remote)};}
const json=(value:unknown)=>JSON.stringify(value);
const recent=new Date(Date.now()-86400_000).toISOString();
const entry=(id:string,extra:Record<string,unknown>={})=>({id,title:'Episode '+id,link:'https://example.org/'+id,published:recent,...extra});

test('media controls are removed only from the displayed excerpt',()=>{
  assert.equal(displaySummary('一段原文 · 打开原始媒体 ↗打开原始媒体↗ · 后续内容'),'一段原文 · 后续内容');
  assert.equal(displaySummary('这篇文章讨论怎样打开原始媒体文件。'),'这篇文章讨论怎样打开原始媒体文件。');
});

test('legacy defaults move to the new ones once; values the user chose are never reset',()=>{
  const old={refreshMinutes:30,cacheMB:100,retentionDays:90,inboxNotebook:''};
  const moved=currentSettings(old as never);
  assert.deepEqual([moved.refreshMinutes,moved.cacheMB,moved.retentionDays],[120,200,30]);
  assert.equal(moved.inboxNotebook,'');
  // Already migrated: a user who later picks a former default keeps it.
  assert.equal(currentSettings({...moved,refreshMinutes:30} as never).refreshMinutes,30);
  // A customised value survives the one-time migration.
  const kept=currentSettings({...old,retentionDays:7} as never);
  assert.deepEqual([kept.refreshMinutes,kept.cacheMB,kept.retentionDays],[120,200,7]);
  assert.equal(initialState().settings.cacheMB,200);
});

test('automatic cleanup removes expired ordinary articles with their bodies and keeps everything of value',async()=>{
  const x=memory();await x.repo.load();const DAY=86400_000,now=Date.now();
  const a=(id:string,extra:Record<string,unknown>)=>({id,sourceId:'s',sourceType:'rss',url:'https://e.test/'+id,title:id,guid:id,tags:[],later:false,published:now-40*DAY,...extra}) as Article;
  const articles=[a('old'),a('old-later',{later:true}),a('old-imported',{importedId:'20261101doc'}),a('old-no-date',{published:0,fetchedAt:now-40*DAY}),a('undated-unknown',{published:0}),a('fresh',{published:now-3*DAY})];
  const sources=[{id:'s',url:'https://e.test',title:'S',group:'',tags:[]},{id:'p',url:'https://e.test/p',title:'P',group:'',tags:[],paused:true}] as Source[];
  await x.repo.update(s=>{s.articles=articles;s.sources=sources;s.imports['old-imported']={docId:'20261101doc'} as never;});
  for(const id of articles.map(v=>v.id))await x.repo.saveBody(id,{html:'<p>正文</p>',kind:'feed',checkedPage:true});
  assert.equal(x.repo.state.settings.retentionDays,30);
  const offlineKernel=async()=>{throw Error('no network expected');};
  const rss=new RssService(x.repo,new RemoteClient(offlineKernel as never));
  await rss.prune();
  assert.deepEqual(x.repo.state.articles.map(v=>v.id).sort(),['fresh','old-imported','old-later','undated-unknown']);
  for(const id of ['old','old-no-date']){assert.equal(await x.repo.body(id),undefined,id);}
  assert.ok(await x.repo.body('old-later'),'saved-for-later body stays readable offline');
  // Sources, including the paused one, are untouched by cleanup.
  assert.deepEqual(x.repo.state.sources.map(s=>s.id),['s','p']);
});

test('one detail request yields original and public rewrite; a trusted body is shown again with no request',async()=>{
  let stale=false;const x=setup(u=>{
    if(u.pathname==='/api/sources/dw/entries')return{body:json({entries:[entry('e1',{content:'',rewriteReady:true,assets:{rewrite:true}})]}),headers:{}};
    if(u.pathname==='/api/entry/e1')return{body:json({entry:{content:'<p>Original content</p>'},rewrite:{body:'现成的中文整理。',stale},readingState:{rewrite:{status:'ready'}}}),headers:{}};
    if(u.pathname.endsWith('/rewrite')||u.pathname.endsWith('/translation'))return{body:json({}),headers:{}};
    throw Error('unexpected '+u.pathname);
  });
  await x.repo.load();await x.api.save(qmreader());
  await x.rss.addApi('qmreader',[{id:'dw',name:'Dwarkesh',category:'article',autoRewrite:true,siteUrl:'https://www.dwarkeshpatel.com'}],'G');
  const article=x.repo.state.articles[0];
  const body=await x.rss.read(article);
  assert.ok(body.api?.bundled,'the rewrite arrived with the detail response');
  assert.equal(body.api?.rewrite?.state,'ready');assert.ok(body.api?.rewrite?.html?.includes('中文整理'));
  assert.equal(body.html,'<p>Original content</p>');
  const detailCalls=x.requests.filter(r=>r==='/api/entry/e1').length;
  assert.equal(detailCalls,1);assert.equal(x.requests.filter(r=>r.endsWith('/rewrite')).length,0,'the public rewrite arrives with the detail, no separate request');assert.equal(x.requests.filter(r=>r.endsWith('/translation')).length,1,'translation is fetched once, in the background');
  const before=x.requests.length;const again=await x.rss.read(article);
  assert.equal(x.requests.length,before,'a trusted body is not requested again');assert.ok(again.api?.rewrite?.html);
  // Upstream keeps an older-but-complete rewrite readable; it stays available and is labelled.
  await x.repo.update(()=>{});stale=true;
  const aged={...again,api:{...again.api!,checkedAt:0,rewrite:{...again.api!.rewrite!,retryAt:0}}} as never;
  const refreshed=await x.api.body(article,aged);
  assert.equal(refreshed.api?.rewrite?.state,'ready');assert.equal(refreshed.api?.rewrite?.stale,true);assert.ok(refreshed.api?.rewrite?.html);
});

test('a failed request never replaces a readable body with an empty one',async()=>{
  let offline=false,empty=false;
  const x=setup(u=>{if(offline)throw Error('offline');if(u.pathname.endsWith('/rewrite')||u.pathname.endsWith('/translation'))return{body:json(u.pathname.endsWith('/rewrite')?{rewrite:null,status:'ready'}:{}),headers:{}};return{body:json({entry:{content:empty?'':undefined}}),headers:{}};});
  await x.repo.load();
  const article={id:'a1',sourceId:'s1',sourceType:'api',url:'https://e.test/a',title:'T',tags:[],later:false,published:0,api:{serviceId:'qmreader',entryId:'a1',version:'v1'}} as Article;
  const cached={html:'<p>已缓存的正文</p>',kind:'feed' as const,checkedPage:true,api:{serviceName:'QMReader',originalKind:'x',version:'v1',checkedAt:0,rewrite:{state:'ready',html:'缓存改写',checkedAt:0,retryAt:0}}};
  await x.api.save(qmreader());
  offline=true;const kept=await x.api.body(article,cached as never);
  assert.equal(kept.html,'<p>已缓存的正文</p>');assert.ok(kept.api?.rewrite?.html,'offline keeps the cached rewrite');
  offline=false;empty=true;const still=await x.api.body(article,{...kept,api:{...kept.api!,checkedAt:0,rewrite:{...kept.api!.rewrite!,retryAt:0}}} as never);
  assert.equal(still.html,'<p>已缓存的正文</p>','an empty detail answer does not erase the local body');
  assert.equal(still.api?.rewrite?.html,'缓存改写');assert.equal(still.api?.rewrite?.stale,true);
});

test('temporary upstream versions keep the cached rewrite and translation, and readable timestamped text can replace a placeholder',async()=>{
  let ready=false;
  const x=setup(u=>u.pathname.endsWith('/translation')?{body:json(ready?{status:'ready',translation:{content:[{target:'新版译文'}]}}:{status:'processing'})}:{body:json({
    entry:{content:ready?'<p>03:30 我们讨论了为何技术投资并不必然带来新增收入。</p>':'<p>文章标题</p><p><a href="https://example.org/p">阅读原文</a></p>'},
    readingState:{rewrite:{status:ready?'ready':'processing'}},rewrite:{body:ready?'最新中文改写':''},
  })});
  await x.repo.load();await x.api.save(qmreader());
  const a={id:'versions',sourceId:'source',url:'https://example.org/p',title:'文章标题',api:{serviceId:'qmreader',entryId:'p',version:'v2'}} as Article;
  const cached={html:'<p>已有原文</p>',kind:'feed' as const,api:{version:'v1',serviceName:'QMReader',originalKind:'订阅正文',checkedAt:1,
    rewrite:{html:'旧中文改写',state:'ready',checkedAt:1,retryAt:Infinity},translation:{html:'旧译文',state:'ready',checkedAt:1,retryAt:Infinity}}};
  const kept=await x.api.body(a,cached);
  assert.equal(kept.html,cached.html);assert.equal(kept.api?.rewrite?.html,'旧中文改写');assert.equal(kept.api?.translation?.html,'旧译文');
  assert.ok(kept.api?.rewrite?.stale&&kept.api?.translation?.stale);
  ready=true;const fresh=await x.api.body({...a,api:{...a.api!,version:'v3'}},kept);
  assert.match(fresh.html,/03:30 我们讨论了/);assert.match(fresh.api!.rewrite!.html!,/最新中文/);assert.match(fresh.api!.translation!.html!,/新版译文/);
});

test('podcasts that depend on a generated rewrite wait until upstream reports it ready; Chinese full-text sources are not filtered',async()=>{
  let ready=false;const x=setup(u=>{
    const key=u.pathname.split('/')[3];
    if(u.pathname.endsWith('/entries'))return{body:json({entries:[entry('p1',{rewriteReady:ready,sourceId:key}),entry('p2',{rewriteReady:false,sourceId:key}),entry('p3',{rewriteReady:true,sourceId:key})],hasMore:false}),headers:{}};
    return{body:json({sources:[]}),headers:{}};
  });
  await x.repo.load();await x.api.save(qmreader());
  await x.rss.addApi('qmreader',[{id:'nt',name:'词元之外',category:'podcast',autoRewrite:true},{id:'np',name:'No Priors',category:'podcast',autoRewrite:false}],'G');
  assert.deepEqual(x.repo.state.articles.map(a=>x.repo.state.sources.find(s=>s.id===a.sourceId)?.api?.sourceKey+':'+a.api!.entryId).sort(),['np:p1','np:p2','np:p3','nt:p3']);
  assert.equal(x.repo.state.sources.find(s=>s.api?.sourceKey==='nt')?.api?.waiting,2,'unready entries are counted, not deleted');
  ready=true;
  await x.rss.refresh();
  const listed=new Set(x.repo.state.articles.map(a=>x.repo.state.sources.find(s=>s.id===a.sourceId)?.api?.sourceKey+':'+a.api?.entryId));
  assert.ok(listed.has('nt:p1'),'a ready entry joins the list on a later refresh');
  assert.ok(listed.has('np:p2')&&listed.has('nt:p3'),'an entry without rewrite metadata but with its own full text stays listed');
});

test('source icons are fetched once, kept in a small local file and never borrowed for shared WeChat domains',async()=>{
  let calls=0;const x=setup(u=>{calls++;return{body:Buffer.from([137,80,78,71,13,10,26,10]).toString('base64'),headers:{'content-type':['image/png']}};});
  await x.repo.load();await x.api.save(qmreader());
  const icons=new SourceIcons(x.repo,x.remote,x.api);
  const blog={id:'b',url:'https://rss.qiaomu.ai',title:'B',group:'',tags:[],type:'api',siteUrl:'https://qiaomu.ai',api:{serviceId:'qmreader',sourceKey:'qiaomu-blog'}} as Source;
  const first=await icons.get(blog);assert.ok(first?.startsWith('data:image/png;base64,'));
  assert.equal(calls,1);assert.equal(await icons.get(blog),first);assert.equal(calls,1,'memory hit');
  const again=new SourceIcons(x.repo,x.remote,x.api);assert.equal(await again.get(blog),first);assert.equal(calls,1,'file hit');
  assert.ok(Object.values(x.files.get('icons.json') as Record<string,{at:number}>).length===1);
  assert.equal(await icons.target({...blog,siteUrl:'https://mp.weixin.qq.com/s/abc'}),undefined,'WeChat accounts share one host');
  assert.equal(Object.keys(x.files.get('icons.json') as Record<string,unknown>).length,1);
});
