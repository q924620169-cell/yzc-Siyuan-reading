import {report} from './dom.js';
import {bookPaths, safeAsset} from './model.js';

export function mappedPDFAsset(book,article) {
  return bookPaths(book.id).assets+'source/mapped-pdf/'+article.id+'-'+article.hash+'.pdf';
}

export function mappedAnnotationAsset(book,article) {
  return article.revisions?.find(revision=>revision.hash===article.hash&&safeAsset(revision.file))?.file||
    mappedPDFAsset(book,article).replace(/\.pdf$/,'.json');
}

// The native viewer accepts PDF.js range transport. Only the requested blocks are
// read from the authorized source, and the native annotation sidecar stays private.
export function openMappedPDF(tab,file,annotationAsset,signal) {
  const model=tab.model;
  const load=model?.loadPdf;
  const Range=globalThis.window?.pdfjsLib?.PDFDataRangeTransport;
  if(typeof load!=='function'||!Range)throw Error('当前思源的原生 PDF 阅读器暂不支持外部文件流');
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>finish(Error('思源未能启动原生 PDF 阅读器')),5000);
    const cancel=()=>finish(Error('已关闭 PDF'));
    const finish=error=>{
      clearTimeout(timeout);
      signal.removeEventListener('abort',cancel);
      if(model.loadPdf===replace)model.loadPdf=load;
      if(error)reject(error);else resolve();
    };
    function replace(...args){
      model.loadPdf=load;
      try{
        load.apply(model,args);
        const pdf=model.pdfObject;
        const open=pdf.open;
        // Bind only this PDF tab's first open. The renderer's normal asset loader
        // would otherwise fetch an internal document that does not exist.
        pdf.open=()=>{
          pdf.open=open;
          clearTimeout(timeout);
          return readRanges(pdf,open,Range,file,annotationAsset,signal).then(()=>finish(),finish);
        };
      }catch(error){finish(error);}
    }
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted){cancel();return;}
    if(model.pdfObject)readRanges(model.pdfObject,model.pdfObject.open,Range,file,annotationAsset,signal).then(()=>finish(),finish);
    else model.loadPdf=replace;
  });
}

async function readRanges(pdf,open,Range,file,annotationAsset,signal){
  const initial=new Uint8Array(await file.slice(0,64*1024).arrayBuffer());
  if(signal.aborted)throw Error('已关闭 PDF');
  let closed=false,opening=true,rejectLoad;
  const failed=new Promise((_,reject)=>{rejectLoad=reject;});
  const range=new Range(file.size,initial,initial.length===file.size,file.name);
  range.abort=()=>{closed=true;};
  range.requestDataRange=(start,end)=>{
    void file.slice(start,end).arrayBuffer().then(data=>{
      if(!closed&&!signal.aborted)range.onDataRange(start,new Uint8Array(data));
    }).catch(()=>{
      if(closed||signal.aborted)return;
      closed=true;
      const message=Error('无法继续读取原 PDF，请检查文件是否移走或仍在下载');
      if(opening)rejectLoad(message);else report(message);
      void pdf.close().catch(()=>{});
    });
  };
  const assetURL=location.origin+'/'+annotationAsset;
  pdf.appConfig.file=assetURL;
  try{
    await Promise.race([
      open.call(pdf,{range,disableStream:true,disableAutoFetch:true,url:assetURL,originalUrl:file.name}),
      failed,
    ]);
  }finally{opening=false;}
}
