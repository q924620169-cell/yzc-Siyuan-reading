import {button, el} from './dom.js';
import {ancestors, completion} from './course.js';
import {toggleBranch} from './tree-motion.js';

const articleStatus = state => state?.completed ? '已读完' :
  !state?.unread && (state?.location || state?.pdf || state?.lastRead) ? '阅读中' : '未读';

function paintArticle(row, state, active) {
  const status = articleStatus(state);
  if (row.status.getAttribute('aria-label') !== status) {
    row.status.setAttribute('aria-label', status);
    row.status.dataset.status = status;
    const path = status === '已读完' ? '<path d="m3.7 6 1.6 1.6 3-3" fill="none" stroke="currentColor" stroke-width="1"/>' :
      status === '阅读中' ? '<path d="M6 2.5a3.5 3.5 0 0 1 0 7Z" fill="currentColor"/>' : '';
    row.status.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="3.5" fill="none" stroke="currentColor" stroke-width="1"/>' + path + '</svg>';
  }
  row.button.classList.toggle('selected', active);
  if (active) row.button.setAttribute('aria-current', 'page');
  else row.button.removeAttribute('aria-current');
}

function revealRow(viewport, row) {
  if (!row?.getClientRects().length) return;
  const view = viewport.getBoundingClientRect();
  const target = row.getBoundingClientRect();
  if (target.bottom <= view.top) viewport.scrollTop += target.top - view.top;
  else if (target.top >= view.bottom) viewport.scrollTop += target.bottom - view.bottom;
}

export const courseNavigationMethods = {
  refreshCourseSidebar() {
    const index = this.courseNav;
    if (this.navMode !== '目录' || !index || this.current?.id !== index.bookId ||
        this.course?.manifest.fingerprint !== index.fingerprint ||
        !this.sidebar.contains(index.nav)) return false;
    this.paintCourseNav(index);
    return true;
  },

  paintCourseNav(index, reveal = true) {
    const {article, envelope, tree} = this.course;
    const changedArticle = index.active !== article.id;
    const path = new Set(ancestors(article));
    const query = index.search.value.trim();
    for (const [name, branch] of index.branches) {
      branch.summary.classList.toggle('selected', path.has(name));
      if (!changedArticle || query || !path.has(name) || this.manualCollapsed.has(name)) continue;
      if (branch.summary.getAttribute('aria-expanded') !== 'true') {
        branch.details.open = true;
        branch.children.hidden = false;
        branch.children.inert = false;
        branch.summary.setAttribute('aria-expanded', 'true');
      }
    }
    for (const [id, row] of index.rows) paintArticle(row, envelope.course.articles[id], id === article.id);
    const counter = this.sidebar.querySelector('.yr-course-progress');
    if (counter) {
      const {done, total} = completion(tree, envelope.course.articles);
      const text = `${done} / ${total} 篇已读`;
      if (counter.textContent !== text) counter.textContent = text;
    }
    index.active = article.id;
    if (reveal && changedArticle) {
      const row = index.rows.get(article.id)?.button;
      requestAnimationFrame(() => {
        if (this.courseNav === index && index.active === article.id && index.viewport.isConnected) revealRow(index.viewport, row);
      });
    }
  },

  renderCourseNav(nav) {
    const search = el('input', 'yr-course-search');
    search.type = 'search';
    search.placeholder = '搜索模块或文章';
    search.setAttribute('aria-label', '搜索课程目录');
    search.value = this.courseQuery || '';
    const viewport = el('div', 'yr-course-tree');
    const index = this.courseNav = {nav, viewport, search, rows:new Map(), branches:new Map(),
      bookId:this.current.id, fingerprint:this.course.manifest.fingerprint};
    nav.append(search, viewport);
    const render = reveal => {
      index.rows.clear();
      index.branches.clear();
      const query = search.value.trim().toLowerCase();
      const activePaths = new Set(ancestors(this.course.article));
      const matches = node => node.title.toLowerCase().includes(query) || node.children?.some(matches);
      const fragment = document.createDocumentFragment();
      const walk = (node, parent, inherited = false) => {
        for (const item of node.children || []) {
          const matched = !query || inherited || matches(item);
          if (!matched) continue;
          if (item.type === 'module') {
            const details = el('details', 'yr-course-module');
            details.dataset.path = item.path;
            details.open = !!query || this.manualExpanded.has(item.path) ||
              activePaths.has(item.path) && !this.manualCollapsed.has(item.path);
            const summary = el('summary');
            summary.append(el('span', '', item.title));
            summary.setAttribute('aria-expanded', String(details.open));
            const children = el('div', 'yr-course-children');
            children.hidden = children.inert = !details.open;
            summary.onclick = event => {
              event.preventDefault();
              const opening = summary.getAttribute('aria-expanded') !== 'true';
              toggleBranch(details, opening, viewport);
              if (!query) {
                const changed = opening ? this.manualExpanded : this.manualCollapsed;
                const opposite = opening ? this.manualCollapsed : this.manualExpanded;
                changed.add(item.path);
                opposite.delete(item.path);
              }
            };
            index.branches.set(item.path, {details, summary, children});
            details.append(summary, children);
            walk(item, children, inherited || !!query && item.title.toLowerCase().includes(query));
            parent.append(details);
            continue;
          }
          const row = button(item.title, () => this.switchArticle(item.id));
          row.classList.add('yr-course-article');
          row.dataset.article = item.id;
          row.oncontextmenu = event => { event.preventDefault(); this.courseArticleMenu(item.id, row); };
          const status = el('span', 'yr-article-state');
          row.prepend(status);
          if (item.missing) {
            row.title += ' · 源文件缺失，保留副本';
            row.append(el('small', 'yr-muted', ' · 源文件缺失'));
          }
          index.rows.set(item.id, {button:row, status});
          parent.append(row);
        }
      };
      walk(this.course.tree, fragment);
      viewport.replaceChildren(fragment);
      this.paintCourseNav(index, reveal);
    };
    search.oninput = () => {
      this.courseQuery = search.value;
      render(false);
      viewport.scrollTop = 0;
    };
    render(true);
  },
};
