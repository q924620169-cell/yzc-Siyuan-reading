const root = '/data/storage/petal/yzc-Siyuan-reading';
const ignorePath = '/data/.siyuan/syncignore';
const localRoot = '/data/.siyuan/yzc-reading';
export const originalRule = '/assets/yzc-reader/';
const privateRules = [
  '/.siyuan/yzc-reading/',
  '/storage/petal/yzc-Siyuan-reading/reader/books/',
  '/storage/petal/yzc-Siyuan-reading/reader/operations/',
  '/storage/petal/yzc-Siyuan-reading/reader/*.json',
  '/storage/petal/yzc-Siyuan-reading/rss/*.json',
  '/storage/petal/yzc-Siyuan-reading/rss/images/',
  '/storage/petal/yzc-INL/reader/',
  '/storage/petal/yzc-INL/rss/',
  '/storage/petal/yzc-Reader/',
  '/storage/petal/yzc-RSS/',
];

async function post(path, body, signal) {
  const response = await fetch(path, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal,
  });
  if (!response.ok && response.status !== 404) throw Error(`思源文件接口失败（${response.status}）`);
  return response;
}

export async function workspaceFile(path, signal) {
  const response = await post('/api/file/getFile', {path}, signal);
  if (response.status === 404) return;
  if (response.headers.get('content-type')?.includes('json')) {
    const result = await response.clone().json().catch(() => undefined);
    if (result?.code === 404) return;
    if (typeof result?.code === 'number' && result.code !== 0) throw Error(result.msg || '读取数据失败');
  }
  return await response.blob();
}

export async function workspaceJSON(path, signal) {
  const file = await workspaceFile(path, signal);
  return file && JSON.parse(await file.text());
}

export async function workspaceEntries(path, signal) {
  const response = await post('/api/file/readDir', {path}, signal);
  if (response.status === 404) return [];
  const data = await response.json();
  if (data.code === 404) return [];
  if (data.code !== 0 || !Array.isArray(data.data)) throw Error(data.msg || '无法核对本机文件');
  return data.data;
}

export async function writeWorkspaceFile(path, blob, signal) {
  const form = new FormData();
  form.append('path', path);
  form.append('file', blob, path.split('/').at(-1));
  const response = await fetch('/api/file/putFile', {method: 'POST', body: form, signal});
  if (!response.ok) throw Error(`思源文件保存失败（${response.status}）`);
  const result = await response.json();
  if (result.code !== 0) throw Error(result.msg || '思源文件保存失败');
}

export async function writeVerifiedJSON(path, data, signal) {
  const content = JSON.stringify(data);
  await writeWorkspaceFile(path, new Blob([content], {type: 'application/json'}), signal);
  if (await (await workspaceFile(path, signal))?.text() !== content) throw Error('保存后校验失败，请重试。');
}

const locks = new Map();
export function syncLock(name, run) {
  if (globalThis.navigator?.locks) return navigator.locks.request('yzc-reading:' + name, run);
  const job = (locks.get(name) || Promise.resolve()).catch(() => {}).then(run);
  locks.set(name, job);
  return job.finally(() => { if (locks.get(name) === job) locks.delete(name); });
}

/** Append a final positive rule if a later user exception would otherwise override it. */
export function mergeIgnoreRules(existing, rules) {
  const lines = existing.split(/\r?\n/);
  const exception = lines.findLastIndex(line => line.startsWith('!'));
  const missing = rules.filter(rule => !lines.slice(exception + 1).includes(rule));
  if (!missing.length) return existing;
  const newline = existing.includes('\r\n') ? '\r\n' : '\n';
  return existing + (existing && !existing.endsWith('\n') ? newline : '') + missing.join(newline) + newline;
}

export function protectLocalData(signal, includeOriginals = false) {
  return syncLock('syncignore', async () => {
    const original = await (await workspaceFile(ignorePath, signal))?.text() || '';
    const rules = includeOriginals ? [...privateRules, originalRule] : privateRules;
    const next = mergeIgnoreRules(original, rules);
    if (original === next) return;
    await writeWorkspaceFile(ignorePath, new Blob([next], {type: 'text/plain'}), signal);
    if (await (await workspaceFile(ignorePath, signal))?.text() !== next) throw Error('本机同步排除规则未能保存。');
  });
}

const devicePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function localDeviceID(signal) {
  return syncLock('device', async () => {
    const path = localRoot + '/device.json';
    const previous = await workspaceJSON(path, signal);
    if (devicePattern.test(previous?.id)) return previous.id;
    const id = crypto.randomUUID();
    await writeVerifiedJSON(path, {version: 1, id}, signal);
    return id;
  });
}

export const sharedPath = (module, name) => `${root}/${module}/shared/${name}`;
export const localMarker = name => `${localRoot}/${name}-v1.json`;
export const laterThan = (a, b) => !b || a.at > b.at || a.at === b.at && a.device > b.device;

/** Each frontend reads all peer records and writes only the current workspace's record. */
export class DeviceRecords {
  constructor(module, device, signal) {
    this.prefix = sharedPath(module, 'devices');
    this.device = device;
    this.signal = signal;
  }

  async all() {
    const files = await workspaceEntries(this.prefix, this.signal);
    return (await Promise.all(files.filter(file => !file.isDir && devicePattern.test(file.name.replace(/\.json$/, '')) && file.name.endsWith('.json')).map(async file => {
      const device = file.name.slice(0, -5);
      const value = await workspaceJSON(`${this.prefix}/${file.name}`, this.signal);
      return value?.version === 1 && value.device === device && value.records && typeof value.records === 'object' ? value : undefined;
    }))).filter(Boolean);
  }

  update(edit) {
    return syncLock(this.prefix + '/' + this.device, async () => {
      const path = `${this.prefix}/${this.device}.json`;
      const current = await workspaceJSON(path, this.signal);
      const record = current || {version: 1, device: this.device, records: {}};
      if (record.version !== 1 || record.device !== this.device || !record.records) throw Error('本机同步记录格式无法识别。');
      if (edit(record.records)) await writeVerifiedJSON(path, record, this.signal);
      return record;
    });
  }
}
