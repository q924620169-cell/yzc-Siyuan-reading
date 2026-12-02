import {button, confirm, el, field, modal} from './dom.js';
import {paintCover} from './shelf-cards.js';
import {revealContent} from '../../../shared/motion.js';

const reserved = new Set(['all', 'reading', 'done', '全部书籍', '正在阅读', '已读完']);

function validateName(ui, name, previous) {
  if (!name) throw Error('请输入书单名称。');
  if (name !== previous && (reserved.has(name) || ui.lists().includes(name))) {
    throw Error('这个名称已经在使用。');
  }
}

function showError(input, status, error) {
  input?.setAttribute('aria-invalid', 'true');
  status.textContent = error.message;
}

export const shelfListMethods = {
  activeList() {
    return reserved.has(this.filter) ? undefined : this.lists().find(name => name === this.filter);
  },

  defaultLists() {
    const name = this.activeList();
    return name ? [name] : [];
  },

  renderListCards(nav) {
    const grouped = new Map(this.lists().map(name => [name, []]));
    for (const book of this.library.books) {
      for (const name of book.lists) grouped.get(name)?.push(book);
    }
    const existing = new Map([...nav.children].map(card => [card.dataset.booklist, card]));
    let index = 0;
    for (const [name, books] of grouped) {
      const previewBooks = books.slice(0, 4);
      const signature = JSON.stringify([books.length, previewBooks.map(book => [book.id, book.cover, book.title, book.author])]);
      let card = existing.get(name);
      existing.delete(name);
      if (!card) {
        card = button(name, () => this.selectShelf(name));
        card.classList.add('yr-list-card');
        card.dataset.booklist = name;
      }
      if (this.filter === name) card.setAttribute('aria-current', 'page');
      else card.removeAttribute('aria-current');
      const position = nav.children[index++];
      if (position !== card) nav.insertBefore(card, position || null);
      if (card.dataset.preview === signature) continue;
      card.dataset.preview = signature;
      const top = el('span', 'yr-list-card-top');
      const count = el('span', 'yr-muted', String(books.length));
      count.setAttribute('aria-label', `${books.length} 本书`);
      const arrow = el('span', 'yr-list-card-arrow', '›');
      arrow.setAttribute('aria-hidden', 'true');
      top.append(el('span', 'yr-list-card-name', name), count, arrow);
      card.replaceChildren(top);
      if (books.length) {
        const preview = el('span', 'yr-list-preview');
        preview.setAttribute('aria-hidden', 'true');
        for (const book of previewBooks) {
          const item = el('span', 'yr-list-preview-item');
          const cover = el('span', 'yr-cover yr-cover-thumb');
          cover.dataset.previewBook = book.id;
          paintCover({cover}, book);
          cover.classList.toggle('yr-local-missing', book.localFile === 'missing');
          item.append(cover, el('span', 'yr-list-preview-title', book.title));
          preview.append(item);
        }
        card.append(preview);
      }
    }
    for (const card of existing.values()) card.remove();
  },

  newList() {
    modal('新建书单', (body, footer, close) => {
      const name = field('书单名称');
      const status = el('p', 'yr-inline-error');
      status.setAttribute('role', 'alert');
      body.append(name.wrap, status);
      const save = button('创建', async () => {
        const value = name.input.value.trim();
        const dialog = body.closest('dialog');
        save.disabled = true;
        dialog.dataset.busy = 'true';
        try {
          validateName(this, value);
          await this.library.setLists([...this.lists(), value]);
          this.filter = value;
          this.query = '';
          dialog.dataset.busy = 'false';
          close();
          this.shelf();
        } catch (error) {
          showError(name.input, status, error);
          name.input.focus();
        } finally {
          dialog.dataset.busy = 'false';
          save.disabled = false;
        }
      });
      name.input.autofocus = true;
      name.input.oninput = () => { status.textContent = ''; name.input.removeAttribute('aria-invalid'); };
      name.input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) save.click(); };
      footer.append(save);
    });
  },

  paintShelfTitle() {
    const name = this.activeList();
    if (name && this.titleEdit?.name === name && this.titleEdit.input.isConnected) return;
    this.titleEdit = undefined;
    const title = name || ({all: '全部书籍', reading: '正在阅读', done: '已读完'})[this.filter] || '全部书籍';
    if (!name) {
      this.shelfTitle.textContent = title;
      return;
    }
    if (this.shelfTitle.firstElementChild?.textContent === title) return;
    const edit = button(title, () => this.editListTitle(name));
    edit.classList.add('yr-title-edit-trigger');
    edit.title = '重命名书单';
    edit.setAttribute('aria-label', `${title}，重命名书单`);
    this.shelfTitle.replaceChildren(edit);
  },

  editListTitle(name) {
    const input = el('input', 'yr-title-edit');
    input.value = name;
    input.setAttribute('aria-label', '书单名称');
    const status = el('span', 'yr-inline-error yr-title-error');
    status.setAttribute('role', 'alert');
    this.titleEdit = {name, input};
    const finish = (focus = true) => {
      this.titleEdit = undefined;
      this.paintShelfTitle();
      if (focus) this.shelfTitle.firstElementChild?.focus();
      this.sizeShelfSearch();
    };
    input.oninput = () => { status.textContent = ''; input.removeAttribute('aria-invalid'); };
    input.onblur = () => {
      if (!input.readOnly && !status.textContent && this.titleEdit?.input === input) finish(false);
    };
    input.onkeydown = async event => {
      if (event.isComposing || input.readOnly) return;
      if (event.key === 'Escape') { event.stopPropagation(); finish(); return; }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      event.stopPropagation();
      const next = input.value.trim();
      try {
        validateName(this, next, name);
        if (next !== name) {
          input.readOnly = true;
          await this.library.renameList(name, next);
          if (this.filter === name) {
            this.filter = next;
            const previous = this.shelfKey;
            this.shelfKey = next + '|' + this.query;
            this.shelfPositions?.set(this.shelfKey, this.shelfPositions.get(previous) || 0);
          }
          this.renderSidebar();
          this.renderBooks();
          this.rememberSession();
        }
        if (this.titleEdit?.input === input) finish(document.activeElement === input);
      } catch (error) {
        showError(input, status, error);
      } finally {
        input.readOnly = false;
      }
    };
    this.shelfTitle.replaceChildren(input, status);
    input.focus();
    input.select();
  },

  appendListSettings(body, close) {
    const name = !this.current && !this.database && this.activeList();
    if (!name) return;
    const actions = el('div', 'yr-settings-group yr-list-settings');
    if (this.library.books.length) actions.append(button('管理书籍', () => { close(); this.manageListBooks(name); }));
    actions.append(button('删除书单', async () => {
        if (!await confirm('删除书单', `删除「${name}」及其中的书籍关联？藏书、原文件、阅读进度、书签和划线会保留。`)) return;
        await this.library.deleteList(name);
        close();
        if (this.filter === name) { this.filter = 'all'; this.query = ''; }
        this.shelf();
      }));
    body.append(el('div', 'yr-settings-heading', '书单设置'), actions);
  },

  manageListBooks(name) {
    const books = [...this.library.books];
    if (!books.length) return;
    modal('管理书籍', (body, footer, close) => {
      const search = field('搜索藏书', '', 'search');
      const choices = el('div', 'yr-book-choices');
      const status = el('p', 'yr-inline-error');
      status.setAttribute('role', 'alert');
      const empty = el('p', 'yr-muted', '没有找到匹配的藏书');
      const rows = books.map(book => {
        const row = el('label');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = book.lists.includes(name);
        const info = el('span', 'yr-book-choice-info');
        const title = el('span', '', book.title);
        title.title = book.title;
        info.append(title);
        if (book.author) info.append(el('small', 'yr-muted', book.author));
        row.append(input, info);
        choices.append(row);
        return {row, input, id: book.id, checked: input.checked, text: `${book.title} ${book.author}`.toLowerCase()};
      });
      choices.append(empty);
      empty.hidden = true;
      search.input.oninput = () => {
        const query = search.input.value.trim().toLowerCase();
        let visible = false;
        for (const {row, text} of rows) {
          row.hidden = !text.includes(query);
          visible ||= !row.hidden;
        }
        empty.hidden = visible;
      };
      search.input.autofocus = true;
      body.append(search.wrap, choices, status);
      const save = button('保存', async () => {
        const dialog = body.closest('dialog');
        save.disabled = true;
        choices.inert = true;
        dialog.dataset.busy = 'true';
        status.textContent = '';
        try {
          await this.library.setMembership(name, new Map(rows.filter(({input, checked}) => input.checked !== checked).map(({id, input}) => [id, input.checked])));
          dialog.dataset.busy = 'false';
          close();
          this.shelf();
        } catch (error) {
          status.textContent = error.message;
        } finally {
          dialog.dataset.busy = 'false';
          save.disabled = false;
          choices.inert = false;
        }
      });
      footer.append(save);
    });
  },

  async removeFromList(book, name) {
    await this.library.setMembership(name, new Map([[book.id, false]]));
    this.shelf();
    this.showListUndo('已从书单移除', book, name, true);
  },

  async addToList(book, name) {
    if (!this.lists().includes(name)) return;
    const changed = await this.library.setMembership(name, new Map([[book.id, true]]));
    if (!changed.has(book.id)) return;
    const message = `已添加到「${name}」`;
    if (this.current || this.database || !this.shelfArea?.checkVisibility()) {
      this.notify?.(message, 2500);
      return;
    }
    this.renderSidebar();
    this.renderBooks();
    this.showListUndo(message, book, name, false);
  },

  showListUndo(message, book, name, restoreMembership) {
    this.shelfUndo?.remove();
    clearTimeout(this.shelfUndoTimer);
    const undo = this.shelfUndo = el('div', 'yr-shelf-undo');
    const label = el('span', '', message);
    label.setAttribute('role', 'status');
    undo.append(label, button('撤销', async () => {
      if (this.lists().includes(name)) await this.library.setMembership(name, new Map([[book.id, restoreMembership]]));
      undo.remove();
      this.shelf();
    }));
    this.root.append(undo);
    revealContent(undo);
    this.shelfUndoTimer = setTimeout(() => undo.remove(), 6500);
    undo.addEventListener('focusin', () => clearTimeout(this.shelfUndoTimer));
    undo.addEventListener('focusout', () => { this.shelfUndoTimer = setTimeout(() => undo.remove(), 6500); });
  },
};
