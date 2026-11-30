import {DeviceRecords, laterThan, localMarker, protectLocalData, sharedPath, syncLock, workspaceEntries, workspaceJSON, writeVerifiedJSON} from '../../../shared/light-sync.js';
import {bookPaths, safeAsset} from './model.js';
import {compactCover, isLightCover, textCover} from './covers.js';
import {markUnread, resetBookProgress} from './reading-progress.js';

const indexPath = sharedPath('reader', 'library.json');
const emptyState = () => ({version:1, bookmarks:[], annotations:[]});
const shorten = (value, max) => typeof value === 'string' ? value.slice(0, max) : undefined;

function progressOf(state) {
  if (!state) return;
  if (state.unread) return {unread:true};
  const location = state.location;
  const pdf = state.pdf;
  const progress = {};
  if (location && Number.isFinite(location.fraction)) progress.location = {
    cfi:shorten(location.cfi, 1024), chapter:shorten(location.chapter, 240),
    fraction:Math.max(0, Math.min(1, location.fraction)), text:shorten(location.text, 160),
  };
  if (Number.isInteger(pdf?.page) && pdf.page > 0) progress.pdf = {
    page:pdf.page, fraction:Math.max(0, Math.min(1, Number(pdf.fraction) || 0)),
    left:Number.isFinite(pdf.left) ? pdf.left : 0,
    top:Number.isFinite(pdf.top) ? pdf.top : null,
  };
  if (typeof state.completed === 'boolean') progress.completed = state.completed;
  if (typeof state.revision === 'string') progress.revision = shorten(state.revision, 96);
  return Object.keys(progress).some(key => key !== 'revision') ? JSON.parse(JSON.stringify(progress)) : undefined;
}

function snapshot(state) {
  if (!state.course) return {reset:state.readReset,position:progressOf(state)};
  return {
    reset:state.readReset,
    current:state.course.currentArticleId || undefined,
    articles:Object.fromEntries(Object.entries(state.course.articles || {}).flatMap(([id, value]) => {
      const progress = progressOf(value);
      return progress ? [[id, progress]] : [];
    })),
  };
}

export function mergeProgress(documents) {
  const books = new Map();
  const accept = (incoming, previous, device) => {
    if (!incoming || !Number.isFinite(incoming.at) || incoming.at <= 0 || !incoming.value) return previous;
    const stamped = {...incoming, device};
    return laterThan(stamped, previous) ? stamped : previous;
  };
  for (const {device, records} of documents) {
    for (const [id, incoming] of Object.entries(records)) {
      if (!/^\d{14}-[a-z0-9]{7}$/.test(id) || !incoming) continue;
      const previous = books.get(id) ?? {articles:new Map()};
      previous.position = accept(incoming.position, previous.position, device);
      previous.reset = accept(incoming.reset, previous.reset, device);
      previous.current = accept(incoming.current, previous.current, device);
      previous.summary = accept(incoming.summary, previous.summary, device);
      for (const [article, value] of Object.entries(incoming.articles || {})) {
        if (!/^\d{14}-[a-z0-9]{7}$/.test(article)) continue;
        const merged = accept(value, previous.articles.get(article), device);
        if (merged) previous.articles.set(article, merged);
      }
      books.set(id, previous);
    }
  }
  return books;
}

function applyPosition(local, shared) {
  if (!shared) return;
  if (shared.unread) { markUnread(local); return; }
  delete local.unread;
  // An older progress record can still carry a useful text anchor for the current revision.
  if (shared.revision && local.revision && shared.revision !== local.revision && shared.location) local.needsReanchor = true;
  const {revision, ...position} = progressOf(shared) || {};
  Object.assign(local, position);
  if (!local.needsReanchor && revision) local.revision = revision;
}

const different = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
const afterReset = (entry, reset) => entry && (!reset || laterThan(entry, reset));
const versionPath = (id, fingerprint) => {
  bookPaths(id);
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('课程指纹格式无效');
  return sharedPath('reader', `courses/${id}-${fingerprint}.json`);
};

export class ReaderSync {
  merged = new Map();
  baselines = new Map();
  localFiles = new Map();
  courseSizes = new Map();
  constructor(device, signal, updateShelf) {
    this.signal = signal;
    this.records = new DeviceRecords('reader', device, signal);
    this.updateShelf = updateShelf;
  }

  async index() {
    const index = await workspaceJSON(indexPath, this.signal);
    if (index && (index.version !== 1 || !Array.isArray(index.lists) ||
        !index.lists.every(value => typeof value === 'string'))) throw Error('共享藏书配置无法识别。');
    return index;
  }

  saveIndex(config) {
    const {avID, docID, keys, schemaReady, lists} = config;
    return writeVerifiedJSON(indexPath, {version:1, avID, docID, keys, schemaReady, lists}, this.signal);
  }

  async reload() {
    this.merged = mergeProgress(await this.records.all());
  }

  overlay(id, local) {
    const remote = this.merged.get(id);
    if (remote) {
      const reset = remote.reset;
      if (reset && local.readReset !== reset.value) {
        resetBookProgress(local);
        local.readReset = reset.value;
      }
      if (afterReset(remote.position, reset)) applyPosition(local, remote.position.value);
      const current = afterReset(remote.current, reset) ? remote.current.value : undefined;
      if (remote.articles.size || typeof current === 'string') {
        local.version = 2;
        local.course ??= {articles:{}};
        local.course.articles ??= {};
        if (typeof current === 'string') local.course.currentArticleId = current;
        for (const [article, record] of remote.articles) {
          if (!afterReset(record, reset)) continue;
          const state = local.course.articles[article] ??= emptyState();
          applyPosition(state, record.value);
          if (!state.unread) state.lastRead = Math.max(state.lastRead || 0, record.at);
        }
        if (local.course.articles[local.course.currentArticleId]?.unread) {
          delete local.course.currentArticleId;
          delete local.course.currentModule;
        }
      }
    }
    this.baselines.set(id, snapshot(local));
    return local;
  }

  pendingWrite(id, state, summary) {
    const before = this.baselines.get(id) || {};
    if (!different(snapshot(state), before)) return;
    // Preserve the departure point for a write interrupted between the two stores.
    const remote = this.merged.get(id);
    const at = Math.max(Date.now(), (remote?.position?.at || 0) + 1,
      (remote?.current?.at || 0) + 1, (remote?.summary?.at || 0) + 1, (remote?.reset?.at || 0) + 1,
      ...[...(remote?.articles.values() || [])].map(item => item.at + 1));
    return {before, summary, at};
  }

  async recover(id, local) {
    const journal = local.pendingReadSync;
    delete local.pendingReadSync;
    if (journal && Number.isFinite(journal.at) && journal.at > 0) {
      await this.publish(id, local, {summary:journal.summary, journal});
    }
  }

  async publish(id, state, {seed, summary, journal} = {}) {
    const next = snapshot(state);
    const previous = journal?.before || (seed ? {} : this.baselines.get(id) || {});
    const remote = this.merged.get(id);
    const reset = next.reset && next.reset !== previous.reset;
    const position = next.position && different(previous.position, next.position);
    const current = next.current && previous.current !== next.current;
    const articles = Object.entries(next.articles || {}).filter(([article, value]) => different(previous.articles?.[article], value));
    if (!(reset || position || current || articles.length || seed && summary)) return;
    const document = await this.records.update(records => {
      const book = records[id] ??= {};
      let dirty = false;
      const put = (target, key, value, prior, legacyAt = seed) => {
        if (!value || seed && target[key]) return;
        const at = journal?.at || Math.max(1, seed ? Number(legacyAt) || 1 : Date.now(),
          seed ? 0 : (prior?.at || 0) + 1, seed ? 0 : (target[key]?.at || 0) + 1);
        if (journal && target[key]?.at >= at) return;
        const duplicate = !different(target[key]?.value, value);
        if (!journal && duplicate && (seed || !laterThan(prior || {at:0, device:''}, {...target[key], device:this.records.device}))) return;
        target[key] = {at, value};
        dirty = true;
      };
      if (reset) put(book, 'reset', next.reset, remote?.reset);
      if (!reset && position) put(book, 'position', next.position, remote?.position);
      if (!reset && current) put(book, 'current', next.current, remote?.current);
      if (!reset && articles.length) {
        book.articles ??= {};
        for (const [article, value] of articles)
          put(book.articles, article, value, remote?.articles.get(article), state.course?.articles[article]?.lastRead || seed);
      }
      if (summary && !reset) put(book, 'summary', summary, remote?.summary);
      return dirty;
    });
    if (!seed) this.baselines.set(id, next);
    const merged = mergeProgress([document]).get(id);
    if (merged) {
      if (!remote) this.merged.set(id, merged);
      else {
        for (const key of ['position','current','summary','reset']) {
          if (merged[key] && laterThan(merged[key], remote[key])) remote[key] = merged[key];
        }
        for (const [key, item] of merged.articles) if (laterThan(item, remote.articles.get(key))) remote.articles.set(key, item);
      }
    }
  }

  applySummary(book) {
    const remote = this.merged.get(book.id);
    if (remote?.reset && !afterReset(remote.summary, remote.reset)) {
      Object.assign(book,{lastRead:0,status:'未开始',progress:0});
      return;
    }
    const summary = remote?.summary?.value;
    const size = summary?.total;
    if (book.kind === '系列课程' && Number.isInteger(size) && size > 0 && remote.articles.size) {
      const done = [...remote.articles.values()].filter(item => afterReset(item, remote.reset) && item.value.completed).length;
      book.progress = Math.min(100, Math.round(done / size * 10000) / 100);
    } else if (summary && typeof summary.progress === 'number' && remote.summary.at >= (book.lastRead || 0)) {
      book.progress = summary.progress;
    }
    if (summary && remote.summary.at > (book.lastRead || 0)) {
      book.lastRead = Math.max(book.lastRead || 0, summary.lastRead || remote.summary.at);
      if (summary.status) book.status = summary.status;
    }
  }

  async registerCourse(id, manifest) {
    const articles = manifest.articles.map(({id, path, hash, format, title, missing}) => ({id, path, hash, format, title, missing}));
    const target = versionPath(id, manifest.fingerprint);
    const existing = await workspaceJSON(target, this.signal);
    if (!existing) await writeVerifiedJSON(target, {version:1, articles}, this.signal);
    else if (existing.version !== 1 || !Array.isArray(existing.articles)) throw Error('共享课程索引无法识别。');
    this.courseSizes.set(id, articles.length);
  }

  async courseIndex(book) {
    const data = await workspaceJSON(versionPath(book.id, book.fingerprint), this.signal);
    if (data?.version !== 1 || !Array.isArray(data.articles)) throw Error('课程目录尚未同步，稍后刷新书架后重试。');
    return data;
  }

  async prepare(library) {
    return syncLock('reader-migration', async () => {
      const marker = localMarker('reader');
      const ready = (await workspaceJSON(marker, this.signal))?.version === 1;
      if (!ready) {
        // The old files stay in place. Write and verify their compact shared equivalents first.
        if (library.config.avID && !await this.index()) await this.saveIndex(library.config);
        for (const book of library.books) {
          const local = await library.localState(book.id);
          if (safeAsset(book.cover) && !isLightCover(book.cover)) {
            const response = await fetch('/' + book.cover, {signal:this.signal});
            if (response.ok) {
              const cover = await compactCover(await response.blob(), book.id, {generated:/\/generated-cover/.test(book.cover), signal:this.signal});
              await library.update(book, {cover});
            } else if (response.status !== 404) throw Error('旧封面无法读取，请重试。');
          }
          const hasFile = await this.checkOne(book) === 'present';
          if (hasFile && book.kind === '系列课程') {
            const original = await library.original(book);
            await this.registerCourse(book.id, JSON.parse(await original.text()));
          }
          const seed = Math.max(1, local.lastRead || book.lastRead || 0);
          await this.publish(book.id, local, {seed, summary:book.lastRead ? {
            progress:book.progress, lastRead:book.lastRead, status:book.status, total:this.courseSizes.get(book.id),
          } : undefined});
        }
      }
      await protectLocalData(this.signal, true);
      if (!ready) await writeVerifiedJSON(marker, {version:1}, this.signal);
    });
  }

  async linkedFile(book) {
    const source = book.kind==='系列课程' && await this.mapped?.record(book.id);
    if (source?.mode==='copy') return source.file;
    const linked = await workspaceJSON(bookPaths(book.id).state + '/linked.json', this.signal);
    return linked?.fingerprint === book.fingerprint && safeAsset(linked.file) &&
      linked.file.startsWith(bookPaths(book.id).assets) ? linked.file : book.file;
  }

  async link(book, file) {
    await writeVerifiedJSON(bookPaths(book.id).state + '/linked.json', {version:1, fingerprint:book.fingerprint, file}, this.signal);
    this.localFiles.set(book.id, {file, original:book.file, status:'present', checked:performance.now()});
  }

  async checkOne(book, listings = new Map()) {
    const mapped = await this.mapped?.localStatus(book);
    if (mapped) return mapped;
    const file = await this.linkedFile(book);
    if (!safeAsset(file)) return 'missing';
    const path = '/data/' + decodeURIComponent(file);
    const parent = path.slice(0, path.lastIndexOf('/'));
    let entries = listings.get(parent);
    if (!entries) {
      entries = workspaceEntries(parent, this.signal);
      listings.set(parent, entries);
    }
    const status = (await entries).some(item => item.name === path.slice(parent.length + 1) && !item.isDir) ? 'present' : 'missing';
    book.localFile = status;
    this.localFiles.set(book.id, {file, original:book.file, status, checked:performance.now()});
    return status;
  }

  async checkBooks(books, force = false) {
    const listings = new Map();
    let index = 0;
    const check = async () => {
      while (!this.signal.aborted && index < books.length) {
        const book = books[index++];
        const cached = this.localFiles.get(book.id);
        const fresh = book.kind!=='系列课程' && cached?.original === book.file && performance.now() - cached.checked < 15000;
        book.localFile = fresh && !force ? cached.status : await this.checkOne(book, listings).catch(() => 'unknown');
      }
    };
    await Promise.all(Array.from({length:Math.min(6, books.length)}, check));
    if (!this.signal.aborted) this.updateShelf?.();
  }

  async forget(id) {
    await this.records.update(records => {
      if (!Object.hasOwn(records,id)) return false;
      delete records[id];
      return true;
    });
    this.merged.delete(id);
    this.baselines.delete(id);
    this.localFiles.delete(id);
    this.courseSizes.delete(id);
  }
}
