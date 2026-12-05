import './environment';import test from 'node:test';import assert from 'node:assert/strict';
import {dedupeReaderBody,readerHtml,repostedCover} from '../src/ui/reader-format';import {Repository} from '../src/storage';import {RssService} from '../src/service';import {RemoteClient,type Kernel} from '../src/kernel';
test('display removes source object placeholders without changing citation spacing, URLs or code',()=>{
 const html='<blockquote><p>Quote<br><br>– \uFFFC<strong><a href="https://example.org/@author">Any Author</a></strong></p></blockquote><code>\uFFFC</code>',d=new DOMParser().parseFromString(readerHtml(html),'text/html');assert.equal(d.querySelector('blockquote')!.textContent,'Quote– Any Author');assert.equal(d.querySelector('a')!.getAttribute('href'),'https://example.org/@author');assert.equal(d.querySelectorAll('br').length,2);assert.equal(d.querySelector('code')!.textContent,'\uFFFC');assert.equal(readerHtml(html).includes('\uFFFD'),false);
});

const cover='https://media.example/cover.jpg',chart='https://media.example/chart.jpg';
const proxy=`https://proxy.example/image?u=${encodeURIComponent(cover)}`;
test('a repost with a separate lead image keeps the author’s lead and discards only the injected cover',()=>{
 const root=document.createElement('article'),lead='https://media.example/author-crop.jpg';
 const html=`<p>山杉 2026-12-04 16:30 北京</p><p>以下文章来源于：研究所</p><strong>研究所</strong><p>关注科技前沿</p><p><img src="${cover}"></p><p>开篇引语。</p><p><img src="${lead}"></p><p>作者署名</p><h2>正文</h2><p><img src="${chart}"></p><p>后文有理由再次引用封面。</p><p><img src="${cover}"></p>`;
 root.innerHTML=readerHtml(html,true);
 assert.ok(repostedCover(root,cover));dedupeReaderBody(root,['标题'],'',cover);
 assert.deepEqual([...root.querySelectorAll('img')].map(i=>i.dataset.rssSrc),[lead,chart,cover]);
 assert.match(root.textContent!,/关注科技前沿.*开篇引语。.*作者署名/);
 assert.equal(repostedCover(root,cover),undefined,'the filter is safe to run again');
 root.innerHTML=readerHtml(html.replace(`<p><img src="${lead}"></p>`,''),true);
 assert.equal(repostedCover(root,cover),undefined,'retain the only opening picture');
 root.innerHTML=readerHtml(html.replace('以下文章来源于：研究所','研究所相关文章'),true);
 assert.equal(repostedCover(root,cover),undefined,'regular introductions are left alone');
});
function display(html:string,titles:string[],hero=cover){
 const root=document.createElement('article');root.innerHTML=readerHtml(html,true);
 const alt=dedupeReaderBody(root,titles,hero);return {root,alt,images:[...root.querySelectorAll<HTMLImageElement>('img')].map(i=>i.dataset.rssSrc)};
}
test('reader removes the repeated introductory title and cover plus adjacent image copies',()=>{
 const html=`<h1>回放 1753 次，结果如何？</h1><p>第一段。</p><p>开头的背景。</p><p><img src="${cover}"></p><p><img src="${proxy}" alt="开头插画"></p><h2>测试结果</h2><p><img src="${chart}"></p><p><a href="${chart}"><img src="${chart}" alt="测试结果图"></a></p><p>图一说明</p><p>后面再次讨论这张图。</p><p><img src="${chart}"></p><h3>回放 1753 次，结果如何？</h3>`;
 const shown=display(html,['回放1753次：结果如何']);
 assert.equal(shown.alt,'开头插画');assert.deepEqual(shown.images,[chart,chart]);
 assert.equal(shown.root.querySelector('img')?.alt,'测试结果图');assert.equal(shown.root.querySelector('h1'),null);
 assert.equal(shown.root.querySelector('h2')?.textContent,'测试结果');assert.equal(shown.root.querySelector('h3')?.textContent,'回放 1753 次，结果如何？');
 assert.match(shown.root.textContent!,/图一说明/);assert.match(html,/<h1>/,'input remains unchanged');
 assert.deepEqual(display(html,['回放1753次：结果如何'],'').images,[cover,chart,chart],'when the hero is unavailable the body keeps its cover');
});

test('QMReader mirrored media gallery gives way to contextual illustrations and captions',()=>{
 const gallery=(url:string,alt='')=>`<figure><img src="${url}" alt="${alt}"><figcaption><a href="${url}">打开原始媒体 ↗</a></figcaption></figure>`;
 const html=`<h2>Original title</h2>${gallery(proxy)}${gallery(chart,'统计图')}<h1>Original title</h1><p>Dec 3, 2026</p><p>Research team</p><p>Authors</p><p><img src="${cover}"></p><h2>Results</h2><figure><img src="${chart}"><figcaption>图一，实验结果</figcaption></figure>`;
 const shown=display(html,['原文标题']);
 assert.deepEqual(shown.images,[chart]);assert.equal(shown.root.querySelector('h1')?.textContent,'Original title');
 assert.equal(shown.root.querySelector('h2')?.textContent,'Results');assert.equal(shown.root.querySelector('img')?.alt,'统计图');
 assert.equal(shown.root.querySelector('figcaption')?.textContent,'图一，实验结果');
});

test('byline, bilingual headings and meaningful captioned or later uses remain distinct',()=>{
 const vr=display(`<p>原创 作者 2026-12-03 07:56 北京</p><p><img src="${proxy}"></p><p>AI Will Make VR Great Again</p><figure><img src="${cover}"><figcaption>对比图的独立说明。</figcaption></figure>`,['AI让VR再次伟大']);
 assert.deepEqual(vr.images,[cover]);assert.match(vr.root.textContent!,/原创 作者.*AI Will Make VR Great Again.*独立说明/);
 const translated=display(`<div class="rss-bilingual-pair" data-rss-block="b0"><h1>Original Article!</h1><h1>译文标题。</h1></div><h2>First chapter</h2><p><img src="${cover}"></p><p>First figure explained.</p><figure><img src="${cover}"><figcaption>Second section's figure.</figcaption></figure>`,['Original article','译文标题']);
 assert.equal(translated.root.querySelector('.rss-bilingual-pair'),null);assert.deepEqual(translated.images,[cover,cover]);
 assert.match(translated.root.textContent!,/First chapter/);
});
test('refresh activity is range-aware, coalesces same scope and clears on failure',async()=>{
 const files=new Map<string,unknown>(),repo=new Repository({load:async k=>files.get(k),save:async(k,v)=>{files.set(k,structuredClone(v));},remove:async()=>{}});await repo.load();await repo.update(s=>{s.sources=[{id:'s',url:'https://example.org/feed',title:'Source',group:'G',tags:[]}];});let release!:()=>void,calls=0;const gate=new Promise<void>(r=>release=r),service=new RssService(repo,new RemoteClient((async()=>{calls++;await gate;throw Error('offline');}) as Kernel));let notifications=0;service.subscribeRefresh(()=>notifications++);const first=service.refresh(['s']),same=service.refresh(['s']);assert.equal(service.isRefreshing(['s']),true);assert.equal(service.isRefreshing(['other']),false);release();await Promise.all([first,same]);assert.equal(calls,1);assert.equal(service.isRefreshing(['s']),false);assert.equal(notifications,2);service.dispose();
});
