import {button, el, modal} from './dom.js';
import {digest, persistCourse, planUpdate, scanFolder} from './course.js';
import {pdfAssetName, pdfFingerprint} from './pdf.js';
import {isMapping} from './mapped-courses.js';

async function linkCourse(library, book, files, status, acceptChanges) {
  const previous = await library.sync.courseIndex(book);
  const scan = await scanFolder(files, (done, total) => { status.textContent = `正在核对 ${done} / ${total} 个文件…`; });
  const plan = planUpdate(scan, previous);
  const changed = scan.fingerprint !== book.fingerprint;
  if (changed && !acceptChanges) return {plan, scan, previous, changed};
  if (!plan.changes.some(item => item.prior)) throw Error('这个文件夹和原课程没有匹配的文章，请选择正确的文件夹。');
  const id = book.id;
  // The peer provides IDs and hashes. Its physical paths are not part of the shared index.
  const materialized = {...plan, missing:[]};
  const {manifest, failures} = await persistCourse(library, scan, materialized, undefined, id);
  if (failures.length) throw Error(failures.map(item => item.path + '：' + item.error).join('\n'));
  const file = await library.persist(new File([JSON.stringify(manifest)], 'course.json'), id, 'linked-index-' + manifest.fingerprint);
  await library.sync.link(book, file);
  return {changed, missing:plan.missing.length};
}

export function relinkBook(book) {
  if (book.storageMode==='mapped'||isMapping(book)&&book.storageMode!=='copy') return this.linkMapped(book);
  if (!this.library.sync) return;
  const course = book.kind === '系列课程';
  modal('关联本机文件', (body, footer, close) => {
    const picker = el('input');
    picker.type = 'file';
    picker.hidden = true;
    picker.webkitdirectory = course;
    if (!course) picker.accept = '.' + book.format.toLowerCase();
    const status = el('p','yr-muted', course ? '选择这门课在本机的文件夹。' : `选择《${book.title}》的 ${book.format} 文件。`);
    status.setAttribute('role', 'status');
    const error = el('p', 'yr-inline-error');
    error.setAttribute('role', 'alert');
    const select = button(course ? '选择课程文件夹' : '选择文件', () => picker.click());
    const useVersion = button('关联这个版本', () => link(true));
    useVersion.hidden = true;
    let files;
    const link = async (acceptChanges = false) => {
      if (!files?.length) return;
      const dialog = body.closest('dialog');
      dialog.dataset.busy = 'true';
      select.disabled = useVersion.disabled = true;
      error.textContent = '';
      status.textContent = course ? '正在核对课程目录…' : '正在核对文件指纹…';
      try {
        if (course) {
          const result = await linkCourse(this.library, book, files, status, acceptChanges);
          if (result.plan) {
            const {added, changed, missing, moved} = result.plan.counts;
            status.textContent = `目录有变化。新增 ${added} 篇、更新 ${changed} 篇、移动 ${moved} 篇、缺少 ${missing} 篇。原阅读记录会保留，位置无法匹配时会提示核对。`;
            useVersion.hidden = false;
            return;
          }
          this.notify?.(result.missing ? `已关联本机课程，${result.missing} 篇原文章的进度已保留，待补齐后可继续阅读。` : '已关联本机课程', 3500);
        } else {
          const [file] = files;
          const format = file.name.split('.').at(-1).toUpperCase();
          if (format !== book.format) throw Error(`请选择 ${book.format} 文件。`);
          const hash = format === 'PDF' ? await pdfFingerprint(file) : await digest(file);
          if (hash !== book.fingerprint) throw Error('这个文件和藏书中的原件不同，请选择同一份文件。');
          status.textContent = '正在保存本机副本…';
          const path = format === 'PDF'
            ? await this.library.persistPDF(file, book.id, 'source/relinked/' + pdfAssetName(file.name), hash)
            : await this.library.persist(file, book.id, 'linked-original');
          await this.library.sync.link(book, path);
          this.notify?.('已关联本机文件', 2200);
        }
        book.localFile = 'present';
        dialog.dataset.busy = 'false';
        close();
        this.paintFileAvailability();
      } catch (failure) {
        status.textContent = '';
        error.textContent = failure.message;
      } finally {
        dialog.dataset.busy = 'false';
        select.disabled = useVersion.disabled = false;
      }
    };
    picker.onchange = () => {
      files = [...picker.files];
      picker.value = '';
      useVersion.hidden = true;
      void link();
    };
    body.append(status, error, picker);
    footer.append(useVersion, select);
  });
}
