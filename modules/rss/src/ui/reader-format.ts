/** Display-only cleanup; original source, translation hashes and trusted URLs remain intact. */
export function readerHtml(html:string,deferImages=false):string{
  const doc=new DOMParser().parseFromString(html,'text/html'),walk=doc.createTreeWalker(doc.body,4);
  while(walk.nextNode()){const text=walk.currentNode as Text;if(!text.parentElement?.closest('pre,code,kbd,samp,math'))text.data=text.data.replace(/\uFFFC/g,'');}
  if(deferImages)for(const image of doc.querySelectorAll('img[src]')){image.setAttribute('data-rss-src',image.getAttribute('src')!);image.removeAttribute('src');}
  return doc.body.innerHTML;
}
