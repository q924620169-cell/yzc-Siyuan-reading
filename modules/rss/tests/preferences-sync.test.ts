import assert from 'node:assert/strict';
import test from 'node:test';
import {ReadingSync} from '../src/reading-sync';
import {Repository} from '../src/storage';
import {initialState,setSourceGroups,type Article,type Source} from '../src/model';
import {ApiSources,qmreader} from '../src/api-source';
import {RemoteClient} from '../src/kernel';

test('two isolated devices merge existing RSS settings and preserve deletion, private data, and article identity',async()=>{
  const restore=globalThis.fetch,signal=new AbortController().signal;
  const one='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',two='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const A=new Map<string,Blob>(),B=new Map<string,Blob>();let disk=A,failShared=false;
  globalThis.fetch=async(input,init)=>{
    const data=init?.body;
    if(input==='/api/file/putFile'){
      const form=data as FormData,path=String(form.get('path'));
      if(failShared&&path.includes('/shared/'))return Response.json({code:-1,msg:'interrupted'});
      disk.set(path,form.get('file') as Blob);return Response.json({code:0});
    }
    const {path}=JSON.parse(String(data));
    if(input==='/api/file/getFile')return disk.has(path)?new Response(disk.get(path)):new Response(null,{status:404});
    if(input==='/api/file/readDir')return Response.json({code:0,data:[...disk.keys()].filter(k=>k.startsWith(path+'/')).map(k=>({name:k.split('/').at(-1),isDir:false}))});
    throw Error('unexpected file operation');
  };
  const copy=()=>{
    for(const [path,blob] of A)if(path.includes('/shared/')&&path.endsWith(`/${one}.json`))B.set(path,blob);
    for(const [path,blob] of B)if(path.includes('/shared/')&&path.endsWith(`/${two}.json`))A.set(path,blob);
  };
  const io=()=>{const files=new Map<string,unknown>();return {files,load:async(name:string)=>structuredClone(files.get(name)),save:async(name:string,value:unknown)=>{files.set(name,structuredClone(value));},remove:async(name:string)=>{files.delete(name);}};};
  const makeSource=(id:string,url:string,group:string):Source=>({id,url,title:id,groups:[group],group,tags:[],etag:'private-etag',error:'private-error'});
  const post:Article={id:'local-A',sourceId:'feed-A',guid:'p',url:'https://feed.example/post',title:'Article',published:1,summary:'private summary',author:'',tags:['upstream category'],personalTags:['精选'],later:false,contentKind:'feed'};
  const a=io(),b=io();
  const first=makeSource('feed-A','https://feed.example/rss','A组'),duplicate=makeSource('feed-B','https://feed.example/rss?utm_source=x','B组');
  const config={...qmreader(),requiresAuth:true};
  const api={...makeSource('api','https://rss.qiaomu.ai','A组'),api:{serviceId:'qmreader',sourceKey:'xnews',cursor:'private-cursor'}};
  const privateConfig={...qmreader(),id:'local',params:{access_token:'PRIVATE QUERY'}};
  await a.save('state.json',{...initialState(),sources:[first,api,makeSource('private','https://personal.example/rss?token=PRIVATE_FEED','A组')],groups:['A组'],tags:['精选','upstream category'],articles:[post],settings:{...initialState().settings,treeIcons:false,cacheMB:17}});
  await a.save('api-services.json',[config,privateConfig]);await a.save('api-auth-qmreader.json',{Authorization:'PRIVATE HEADER'});
  await b.save('state.json',{...initialState(),sources:[duplicate,makeSource('other','https://other.example/feed','B组')],groups:['B组']});
  const ra=new Repository(a,new ReadingSync(one,signal)),rb=new Repository(b,new ReadingSync(two,signal));
  try{
    failShared=true;await assert.rejects(ra.load(),/interrupted/);
    assert.equal((a.files.get('state.json') as {sources:Source[]}).sources.length,3,'failed seed leaves the original data intact');
    failShared=false;await ra.load();disk=B;await rb.load();copy();await rb.reload();disk=A;await ra.reload();
    assert.equal(ra.state.sources.filter(s=>s.url==='https://feed.example/rss').length,1);
    assert.equal(rb.state.sources.filter(s=>s.url==='https://feed.example/rss').length,1);
    assert.deepEqual(new Set(rb.state.sources.find(s=>s.id==='feed-B')?.groups),new Set(['A组','B组']));
    assert.equal(rb.state.sources.find(s=>s.id==='api')?.api?.cursor,undefined);
    assert.equal(rb.state.sources.find(s=>s.id==='api')?.etag,undefined);
    assert.equal(rb.state.settings.treeIcons,false);assert.equal(rb.state.settings.cacheMB,200);
    assert.ok(!rb.state.tags.includes('upstream category'));
    assert.deepEqual((await rb.apiServices()).map(s=>s.id),['qmreader']);
    const backend=new ApiSources(rb,new RemoteClient(async()=>{throw Error('missing auth must never reach the network');}));
    await assert.rejects(backend.listing(rb.state.sources.find(s=>s.id==='api')!),/在本机.*填写请求头/);

    await ra.update(s=>{s.sources.find(x=>x.id==='feed-A')!.paused=true;s.groups.reverse();});
    disk=B;await rb.update(s=>{const source=s.sources.find(x=>x.id==='feed-B')!;source.title='同一订阅，设备 B 改名';setSourceGroups(source,['B组']);});
    copy();await rb.reload();disk=A;await ra.reload();
    assert.equal(ra.state.sources.find(s=>s.id==='feed-A')?.paused,true);
    assert.equal(ra.state.sources.find(s=>s.id==='feed-A')?.title,'同一订阅，设备 B 改名');
    assert.deepEqual(rb.state.sources.find(s=>s.id==='feed-B')?.groups,['B组']);

    disk=B;await rb.update(s=>{s.tags=s.tags.map(tag=>tag==='精选'?'推荐':tag);},{renameTag:['精选','推荐']});
    await rb.update(s=>{s.articles.push({...post,id:'local-B',sourceId:'feed-B',tags:[],personalTags:undefined});},{ingesting:true});
    assert.deepEqual(rb.state.articles[0].tags,['推荐'],'renamed tag follows the article when that device fetches it later');
    await rb.update(s=>{s.articles=[];});copy();disk=A;await ra.reload();
    assert.ok(ra.state.articles[0].tags.includes('推荐'),'local expiry never propagates as tag removal');

    await ra.update(s=>{s.sources=s.sources.filter(x=>x.id!=='feed-A');});
    disk=B;await rb.update(s=>{s.sources.find(x=>x.id==='feed-B')!.title='未收到删除时改名';});
    copy();await rb.reload();disk=A;await ra.reload();
    assert.ok([ra,rb].every(repo=>!repo.state.sources.some(s=>s.url==='https://feed.example/rss')),'an offline edit cannot resurrect a deleted subscription');
    for(const [path,blob] of A)if(path.includes('/shared/'))assert.doesNotMatch(await blob.text(),/PRIVATE|private-etag|private-error|private-cursor|private summary|"cacheMB"|local-A/);
  }finally{globalThis.fetch=restore;}
});
