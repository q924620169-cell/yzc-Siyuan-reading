import assert from 'node:assert/strict';
import test from 'node:test';
import {localDeviceID, mergeIgnoreRules, originalRule, protectLocalData, sharedPath} from '../shared/light-sync.js';
import {ReaderSync} from '../modules/reader/src/reader-sync.js';
import {markUnread, resetBookProgress} from '../modules/reader/src/reading-progress.js';
import {ReadingSync} from '../modules/rss/src/reading-sync';
import {allFilter, filterArticles, initialState, type Article} from '../modules/rss/src/model';

const privateRoot = '/data/.siyuan/yzc-reading/';
const ignore = '/data/.siyuan/syncignore';
const book = '20261124090000-abcdefg';
const first = '20261124090000-hijklmn';
const second = '20261124090000-opqrstu';

test('sync rules preserve existing text and apply each privacy rule after user exceptions', () => {
  const original = '# 用户配置\r\n.ignore\r\n!/assets/yzc-reader/\r\n';
  const next = mergeIgnoreRules(original, [originalRule]);
  assert.equal(next, original + originalRule + '\r\n');
  assert.equal(mergeIgnoreRules(next, [originalRule]), next);
});

test('independent device records merge reader positions, RSS history and removal, with private files excluded', async () => {
  const originalFetch = globalThis.fetch;
  const a = new Map<string, Blob>(), b = new Map<string, Blob>();
  let disk = a;
  let failPath: string | undefined;
  const devices:{a?:string;b?:string}={};
  const signal = new AbortController().signal;
  const copyShared = () => {
    for (const path of new Set([...a.keys(),...b.keys()])) {
      if (!path.includes('/shared/')) continue;
      if (!a.has(path) || path.endsWith('/'+devices.b+'.json')) a.set(path,b.get(path)!);
      if (!b.has(path) || path.endsWith('/'+devices.a+'.json')) b.set(path,a.get(path)!);
    }
  };
  globalThis.fetch = async (url, options) => {
    if (url === '/api/file/putFile') {
      const form = options?.body as FormData;
      const path = String(form.get('path'));
      if (path===failPath) return Response.json({code:-1,msg:'test write interrupted'});
      disk.set(path, form.get('file') as Blob);
      return Response.json({code:0});
    }
    const {path} = JSON.parse(String(options?.body));
    if (url === '/api/file/getFile') {
      const file = disk.get(path);
      return file ? new Response(file) : new Response(null,{status:404});
    }
    if (url === '/api/file/readDir') {
      const data = [...disk.keys()].filter(file => file.startsWith(path+'/'))
        .map(file => file.slice(path.length+1)).filter(name => !name.includes('/'))
        .map(name => ({name,isDir:false}));
      return Response.json({code:0,data});
    }
    throw Error(String(url));
  };
  try {
    await protectLocalData(signal,true);
    const deviceA = await localDeviceID(signal);
    devices.a=deviceA;
    assert.equal(await localDeviceID(signal),deviceA);
    assert.match(await a.get(ignore)!.text(), /assets\/yzc-reader\//);
    disk = b;
    await protectLocalData(signal,true);
    const deviceB = await localDeviceID(signal);
    devices.b=deviceB;
    assert.notEqual(deviceA,deviceB);
    assert.notEqual(await a.get(privateRoot+'device.json')!.text(),await b.get(privateRoot+'device.json')!.text());
    const readerA = new ReaderSync(deviceA,signal,undefined), readerB = new ReaderSync(deviceB,signal,undefined);
    const rssA = new ReadingSync(deviceA,signal), rssB = new ReadingSync(deviceB,signal);
    const entry:Article = {id:'test-article',sourceId:'test-source',guid:'test',published:100,
      title:'测试文章',url:'https://fixture.invalid/post',later:true,summary:'本机正文',contentKind:'summary',tags:[],author:''};
    const localRSS = {...initialState(),articles:[entry]};
    const rssMarker = privateRoot+'rss-v1.json';
    disk = a;
    failPath = sharedPath('rss', 'devices/'+deviceA+'.json');
    await assert.rejects(rssA.migrate(localRSS), /interrupted/);
    assert.equal(a.has(rssMarker),false);
    failPath = undefined;
    await rssA.migrate(localRSS);
    await rssA.opened(entry,200);
    assert.ok(a.has(rssMarker));
    await readerA.publish(book,{course:{currentArticleId:first,articles:{[first]:{
      location:{cfi:'epubcfi(first)',fraction:.4,text:'文本位置'},completed:false,
      bookmarks:[{text:'这段书签不得同步'}], annotations:[{text:'这段批注不得同步'}],
    }}}});
    copyShared();
    disk = b;
    await rssB.reload();
    const projected = rssB.project(initialState());
    assert.equal(filterArticles(projected,{...allFilter(),mode:'history'})[0].remoteOnly,true);
    assert.equal(filterArticles(projected,{...allFilter(),mode:'later'}).length,1);
    assert.equal(filterArticles(projected,allFilter()).length,0);
    await rssB.setLater(projected.sharedArticles![0],false);
    await readerB.reload();
    const local = readerB.overlay(book, {course:{articles:{[first]:{bookmarks:[{text:'B 的书签'}]}}}});
    assert.equal(local.course.articles[first].location.fraction,.4);
    assert.deepEqual(local.course.articles[first].bookmarks,[{text:'B 的书签'}]);
    local.course.articles[second]={completed:true,location:{fraction:.9}} as any;
    await readerB.publish(book,local);
    copyShared();
    disk = a;
    await rssA.reload();
    await readerA.reload();
    assert.equal(filterArticles(rssA.project(localRSS),{...allFilter(),mode:'later'}).length,0);
    const progress = readerA.overlay(book,{course:{articles:{}}});
    assert.equal(progress.course.articles[second].completed,true);
    assert.equal(progress.course.articles[first].location.fraction,.4);
    for (const [path,file] of a) if(path.includes('/shared/')) {
      assert.doesNotMatch(await file.text(), /不得同步|本机正文|B 的书签/);
    }
    const draft = {course:{articles:{[first]:{location:{fraction:.55}}}}};
    const pending = readerA.pendingWrite(book,draft,undefined);
    const saved = {...draft,pendingReadSync:pending};
    failPath = sharedPath('reader', 'devices/'+deviceA+'.json');
    await assert.rejects(readerA.publish(book,draft,{journal:pending}), /interrupted/);
    failPath = undefined;
    const restarted = new ReaderSync(deviceA,signal,undefined);
    await restarted.reload();
    await restarted.recover(book,saved);
    const recovered = restarted.overlay(book,saved);
    assert.equal(recovered.course.articles[first].location.fraction,.55);
    assert.equal(recovered.course.articles[second].completed,true);

    markUnread(recovered.course.articles[first]);
    markUnread(recovered.course.articles[second]);
    await restarted.publish(book,recovered);
    copyShared();
    disk = b;
    await readerB.reload();
    const note={text:'保留的摘录'};
    const marked = readerB.overlay(book,{course:{currentArticleId:first,articles:{[first]:{
      location:{fraction:.9},pdf:{page:2},bookmarks:[{text:'保留的书签'}],annotations:[note],
    }}}});
    assert.equal(marked.course.articles[first].location,undefined);
    assert.equal(marked.course.articles[first].pdf,undefined);
    assert.equal(marked.course.currentArticleId,undefined);
    assert.deepEqual(marked.course.articles[first].annotations,[note]);
    assert.equal(marked.course.articles[second].completed,undefined);
    resetBookProgress(marked);
    marked.readReset='test-reset';
    await readerB.publish(book,marked);
    copyShared();
    disk = a;
    await restarted.reload();
    const past = {course:{currentArticleId:second,articles:{[second]:{completed:true,location:{fraction:.9}}}}};
    const reset = restarted.overlay(book,past);
    assert.equal(reset.course.currentArticleId,undefined);
    assert.equal(reset.course.articles[second].location,undefined);
    const card={id:book,kind:'系列课程',progress:100,status:'正在阅读',lastRead:400};
    restarted.applySummary(card);
    assert.deepEqual(card,{id:book,kind:'系列课程',progress:0,status:'未开始',lastRead:0});
  } finally {
    globalThis.fetch = originalFetch;
  }
});
