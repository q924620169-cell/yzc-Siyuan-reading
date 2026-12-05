import {sameImage} from '../content';

const heading='h1,h2,h3,h4,h5,h6';
const titleKey=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
const source=(image:Element)=>image.getAttribute('data-rss-src')||image.getAttribute('src')||'';
const same=(a:string,b:string)=>!!a&&!!b&&sameImage(a,b);

/** Display-only cleanup; original source, translation hashes and trusted URLs remain intact. */
export function readerHtml(html:string,deferImages=false):string{
  const doc=new DOMParser().parseFromString(html,'text/html'),walk=doc.createTreeWalker(doc.body,4);
  while(walk.nextNode()){const text=walk.currentNode as Text;if(!text.parentElement?.closest('pre,code,kbd,samp,math'))text.data=text.data.replace(/\uFFFC/g,'');}
  if(deferImages)for(const image of doc.querySelectorAll('img[src]')){image.setAttribute('data-rss-src',image.getAttribute('src')!);image.removeAttribute('src');}
  return doc.body.innerHTML;
}

/** Flatten layout wrappers while keeping figures, paragraphs and bilingual pairs intact. */
function readingBlocks(root:Element):Node[]{
  return [...root.childNodes].flatMap(node=>{
    if(node.nodeType===3&&node.textContent?.trim())return [node];
    if(node.nodeType!==1)return [];
    const element=node as Element;
    return element.matches('article,section,header,main,div:not(.rss-bilingual-pair),span,a')?readingBlocks(element):[node];
  });
}
function pictures(block:Node|undefined):HTMLImageElement[]{
  if(block?.nodeType!==1)return [];
  const element=block as HTMLElement;
  if(element.matches('img'))return [element as HTMLImageElement];
  return element.textContent?.trim()||!element.matches('p,figure,picture')?[]:[...element.querySelectorAll('img')];
}
function headingText(node:Node):string[] {
  if(node.nodeType!==1)return [];
  const element=node as Element;
  if(element.matches(heading)&&!element.querySelector('img'))return [element.textContent??''];
  if(element.matches('.rss-bilingual-pair')&&element.children.length&&[...element.children].every(child=>child.matches(heading)&&!child.querySelector('img')))
    return [...element.children].map(child=>child.textContent??'');
  return [];
}
function mergeAlt(kept:HTMLImageElement,removed:HTMLImageElement):void {
  if(removed.alt&&!kept.alt.split(' · ').includes(removed.alt))kept.alt=kept.alt?`${kept.alt} · ${removed.alt}`:removed.alt;
}
function removePicture(image:HTMLImageElement,root:Element):void {
  let parent=image.parentElement;image.remove();
  while(parent&&parent!==root&&parent.matches('p,figure,picture,a,span')&&!parent.textContent?.trim()&&!parent.querySelector('img,figcaption,video,audio,svg,math,hr')){
    const empty=parent;parent=empty.parentElement;empty.remove();
  }
}

/** A WeChat repost can insert its feed cover between the publisher card and the source's lead art. */
export function repostedCover(root:HTMLElement,cover:string):HTMLImageElement|undefined {
  const blocks=readingBlocks(root);
  const index=blocks.findIndex(block=>pictures(block).length>0);
  if(index<0)return;
  const preamble=blocks.slice(0,index);
  const credit=preamble.findIndex(block=>/^以下文章来源于\s*[:：]?\s*\S/.test(block.textContent?.trim()??''));
  if(credit<0||preamble.length-credit>3||preamble.some(block=>headingText(block).length||(block.nodeType===1&&(block as Element).querySelector('img'))))return;
  const [copy,...extra]=pictures(blocks[index]);
  if(extra.length||copy.alt.trim()||!same(source(copy),cover))return;
  const next=blocks[index+1];
  const standfirst=next?.nodeType===1&&(next as Element).matches('p')&&!((next as Element).querySelector('img'))&&
    (next.textContent?.trim().length??0)<=80;
  const lead=pictures(next)[0]??pictures(standfirst?blocks[index+2]:undefined)[0];
  if(lead&&source(lead)&&!same(source(lead),cover))return copy;
}

/** QMReader can prepend a bare media gallery that mirrors figures in the actual article. */
function removeMediaGallery(blocks:Node[],cover:string):boolean {
  const start=blocks.length&&headingText(blocks[0]).length?1:0;
  const gallery:Element[]=[];
  for(const block of blocks.slice(start)){
    if(block.nodeType!==1)break;
    const element=block as Element;
    if(!element.matches('figure')||element.querySelectorAll('img').length!==1||!/^打开原始媒体[\s↗→]*$/.test(element.textContent?.trim()??'')||!element.querySelector('figcaption a'))break;
    gallery.push(element);
  }
  if(!gallery.length)return false;
  const later=blocks.slice(start+gallery.length),images=later.flatMap(node=>node.nodeType!==1?[]:(node as Element).matches('img')?[node as HTMLImageElement]:[...(node as Element).querySelectorAll('img')]);
  let mirroredCover=false,mirrored=false;
  for(const figure of gallery){
    const copy=figure.querySelector('img')!,original=images.find(image=>same(source(copy),source(image)));
    if(!original)continue;
    mergeAlt(original,copy);mirroredCover||=same(source(copy),cover);mirrored=true;figure.remove();
  }
  if(mirrored&&start&&later.length&&headingText(later[0]).some(title=>titleKey(title)===titleKey(blocks[0].textContent??'')))
    blocks[0].parentNode?.removeChild(blocks[0]);
  return mirroredCover;
}

/** Only remove opening duplicates and adjacent illustrations. Prose and captions delimit later uses. */
export function dedupeReaderBody(root:HTMLElement,titles:readonly string[],cover='',repostCover=''):string {
  const injected=repostCover?repostedCover(root,repostCover):undefined;
  if(injected)removePicture(injected,root);
  const keys=new Set(titles.map(titleKey).filter(Boolean));
  const mirroredCover=removeMediaGallery(readingBlocks(root),cover);
  const blocks=readingBlocks(root);
  let coverCopy:HTMLImageElement|undefined,last:HTMLImageElement|undefined,lead=true,intro=true,firstPicture=true,prose=0;
  for(const [index,block] of blocks.entries()){
    const headings=headingText(block),images=pictures(block);
    if(lead&&headings.some(title=>keys.has(titleKey(title)))){block.parentNode?.removeChild(block);continue;}
    if(!images.length){
      if(block.nodeType===1&&(block as Element).matches('br,p,figure')&&!block.textContent?.trim()&&!(block as Element).querySelector('img,svg,math,hr'))continue;
      last=undefined;
      // A byline or opening caption can precede the first section. A chapter heading ends the intro.
      if(headings.length){if(!lead||prose||!mirroredCover)intro=false;lead=false;}
      else if(block.textContent?.trim()||block.nodeType===1){
        const byline=prose===0&&/^原创\s+[^\n]{1,100}\s+\d{4}-\d{2}-\d{2}\b/.test(block.textContent?.trim()??'');
        if(!byline){lead=false;prose++;}
      }
      if(block.nodeType===1&&(block as Element).querySelector('img'))firstPicture=false;
      continue;
    }
    const following=blocks[index+1],next=images[1]??(following&&pictures(following)[0]);
    const opening=firstPicture&&intro&&(prose===0||(mirroredCover&&prose<=3)||(prose<=2&&next&&same(source(images[0]),source(next))));
    const openingCopy=opening&&same(source(images[0]),cover);
    firstPicture=false;
    for(const image of images){
      if(openingCopy&&image===images[0]){
        coverCopy=last=image;removePicture(image,root);
      }else if(last&&same(source(last),source(image))){mergeAlt(last,image);removePicture(image,root);}
      else last=image;
    }
  }
  return coverCopy?.alt??'';
}
