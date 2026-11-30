import {button, el, field, modal} from './dom.js';
import {dropdown} from './controls.js';
import {coverVersion, isTextCover, textCover} from './covers.js';
import {paintCover} from './shelf-cards.js';

const imageFormats = ['image/png', 'image/jpeg', 'image/webp'];

export function editBook(book) {
  let generation = 0;
  let objectURL;
  const dialog = modal(book.title, (body, footer, close) => {
    const title = field('书名', book.title);
    const author = field('作者', book.author);
    const cover = el('div', 'yr-cover yr-cover-edit-preview');
    const entry = {cover};
    const coverRow = el('div', 'yr-cover-edit');
    const actions = el('div', 'yr-cover-edit-actions');
    const status = el('p', 'yr-inline-error');
    status.setAttribute('role', 'alert');
    const picker = el('input');
    picker.type = 'file';
    picker.accept = imageFormats.join(',');
    picker.hidden = true;
    paintCover(entry, book);
    const change = button('更换封面', () => picker.click());
    const reset = button('恢复默认封面', () => {
      ++generation;
      draft = 'default';
      paintCover(entry, draftBook(), '');
      releasePreview();
      status.textContent = '';
      reset.hidden = true;
      save.disabled = false;
    });
    reset.hidden = !book.cover || isTextCover(book.cover);
    actions.append(change, reset, status);
    coverRow.append(cover, actions, picker);
    body.append(coverRow, title.wrap, author.wrap);
    const lists = this.listChecks(body, book.lists);
    const reading = dropdown('阅读状态', ['未开始', '正在阅读', '已读完'].map(value => ({value, label: value})), book.status);
    body.append(reading.root);
    let serial;
    if (book.kind === '系列课程') {
      serial = dropdown('连载状态', ['', '连载中', '已完结'].map(value => ({value, label: value || '未设置连载状态'})), book.serial || '');
      body.append(serial.root);
    }
    let draft;
    const draftBook = () => ({...book, title: title.input.value.trim() || book.title, author: author.input.value.trim()});
    const releasePreview = () => { if (objectURL) URL.revokeObjectURL(objectURL); objectURL = undefined; };
    title.input.addEventListener('input', () => { if (draft === 'default') paintCover(entry, draftBook(), ''); });
    author.input.addEventListener('input', () => { if (draft === 'default') paintCover(entry, draftBook(), ''); });
    const saveError = el('p', 'yr-inline-error');
    saveError.setAttribute('role', 'alert');
    body.append(saveError);
    const save = button('保存', async () => {
      const sheet = body.closest('dialog');
      sheet.dataset.busy = 'true';
      save.disabled = true;
      body.inert = true;
      saveError.textContent = '';
      try {
        const {title, author} = draftBook();
        const patch = {title, author, lists: lists(), status: reading.value};
        if (serial) patch.serial = serial.value;
        if (draft === 'default') {
          patch.cover = await this.library.persist(textCover({...book, ...patch}), book.id, coverVersion + '-' + crypto.randomUUID());
        } else if (draft) {
          patch.cover = await this.library.persist(draft, book.id, 'cover-' + crypto.randomUUID());
        }
        await this.library.update(book, patch);
        sheet.dataset.busy = 'false';
        close();
        this.shelf();
      } catch (error) {
        saveError.textContent = error.message || '保存失败，请重试。';
      } finally {
        sheet.dataset.busy = 'false';
        save.disabled = false;
        body.inert = false;
      }
    });
    picker.onchange = async () => {
      const file = picker.files[0];
      picker.value = '';
      if (!file) return;
      const request = ++generation;
      let candidate;
      status.textContent = '';
      save.disabled = true;
      try {
        if (!imageFormats.includes(file.type)) throw Error('请选择 PNG、JPEG 或 WebP 图片。');
        candidate = URL.createObjectURL(file);
        const image = new Image();
        image.src = candidate;
        await image.decode();
        if (request !== generation) return;
        draft = file;
        paintCover(entry, draftBook(), candidate);
        releasePreview();
        objectURL = candidate;
        candidate = undefined;
        reset.hidden = false;
      } catch (error) {
        if (request === generation) status.textContent = error instanceof DOMException ? '这张图片无法打开，请换一张。' : error.message;
      } finally {
        if (candidate) URL.revokeObjectURL(candidate);
        if (request === generation) save.disabled = false;
      }
    };
    footer.append(save);
  });
  dialog.addEventListener('close', () => {
    ++generation;
    if (objectURL) URL.revokeObjectURL(objectURL);
  }, {once: true});
}
