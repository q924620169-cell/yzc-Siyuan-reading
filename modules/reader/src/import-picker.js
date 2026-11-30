import {button, el, modal, report} from './dom.js';

export function chooseImportFiles(pick, directory = false) {
  const input = el('input');
  input.type = 'file';
  input.hidden = true;
  input.multiple = !directory;
  input.webkitdirectory = directory;
  if (directory) input.dataset.readerPicker = 'course';
  document.body.append(input);
  input.addEventListener('cancel', () => input.remove(), {once:true});
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.remove();
    if (files.length) void Promise.resolve(pick(files)).catch(report);
  }, {once:true});
  input.click();
}

export function describeImportFiles(paths) {
  const list = el('ul', 'yr-import-files');
  for (const path of paths) {
    const item = el('li', '', path);
    item.title = path;
    list.append(item);
  }
  return list;
}

export function showUnsupportedFiles(files, course) {
  modal('没有可导入的文件', (body, footer, close) => {
    body.append(
      el('p', 'yr-muted', course ? '课程支持 PDF 和 Markdown。' : '书房支持 EPUB、PDF、Markdown 和 TXT。'),
      describeImportFiles(files.map(file => file.webkitRelativePath || file.name)),
    );
    footer.replaceChildren(button('返回', close));
  });
}

export function courseFileSelection(files) {
  return files.map(file => {
    Object.defineProperty(file, 'webkitRelativePath', {configurable:true, value:'未命名课程/' + file.name});
    return file;
  });
}
