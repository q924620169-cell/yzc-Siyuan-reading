// Only a local desktop renderer may open original files. A peer receives no local grant.
export function desktopFolders(win = globalThis.window) {
  if (!win?.require || !win.siyuan?.config?.system?.workspaceDir ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(win.location.hostname)) return null;
  const {ipcRenderer, webUtils, shell} = win.require('electron');
  if (!ipcRenderer || !webUtils) return null;
  const source = folderSource(win.require('node:fs'), win.require('node:path'), win.require('node:url'));
  return {
    ...source, shell,
    storagePath:(workspace,asset)=>win.require('node:path').join(workspace,'data',asset),
    async pick() {
      const result = await ipcRenderer.invoke('siyuan-get', {cmd:'showOpenDialog', title:'选择课程文件夹', properties:['openDirectory'],singleton:'yzc-reading-course'});
      return !result?.canceled && result?.filePaths?.[0] ? source.authorize(result.filePaths[0]) : null;
    },
  };
}

export function sourceStatus(error) {
  if (['ENOENT', 'ENOTDIR'].includes(error?.code)) return 'missing';
  return 'unavailable';
}

export function folderSource(fs, path, url) {
  const files = fs.promises;
  const blocked = () => Object.assign(Error('文件不在已关联的课程文件夹内'), {code:'EACCES'});
  const segments = relative => {
    const parts = relative.split('/');
    if (parts.some(part => !part || part === '.' || part === '..' || /[:\\\x00]/.test(part))) throw blocked();
    return parts;
  };
  async function authorize(directory) {
    const root = await files.realpath(directory);
    if (!(await files.stat(root)).isDirectory()) throw Object.assign(Error('请选择课程文件夹'), {code:'ENOTDIR'});
    return root;
  }
  async function check(root) {
    if (!path.isAbsolute(root) || (await authorize(root)) !== root) throw blocked();
    return root;
  }
  async function resolve(root, relative) {
    let target = await check(root);
    for (const part of segments(relative)) {
      target = path.join(target, part);
      if ((await files.lstat(target)).isSymbolicLink()) throw blocked();
    }
    const actual = await files.realpath(target);
    if (actual !== target || !(await files.stat(actual)).isFile()) throw blocked();
    return actual;
  }
  async function scan(root) {
    await check(root);
    const result = [];
    const prefix = path.basename(root) || path.parse(root).root.replace(/[^a-z0-9]/gi, '') || '课程';
    async function walk(directory, parent = '') {
      if ((await files.lstat(directory)).isSymbolicLink() || await files.realpath(directory) !== directory) throw blocked();
      for (const item of await files.readdir(directory, {withFileTypes:true})) {
        const relative = parent + item.name;
        if (item.isSymbolicLink()) continue;
        const absolute = path.join(directory, item.name);
        if (item.isDirectory()) await walk(absolute, relative + '/');
        else if (item.isFile()) {
          const stamp = await files.lstat(absolute);
          if (!stamp.isFile()) continue;
          result.push(localFile(root, relative, prefix, stamp));
        }
      }
    }
    await walk(root);
    return {root:prefix, files:result};
  }
  function localFile(root, relative, prefix, stamp) {
    async function read(start, end) {
      const target = await resolve(root, relative);
      const file = await files.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const current = await file.stat();
        if (!current.isFile() || !sameStamp(current) || await resolve(root, relative) !== target) throw changed();
        const bytes = new Uint8Array(end - start);
        let offset = 0;
        while (offset < bytes.length) {
          const {bytesRead} = await file.read(bytes, offset, bytes.length - offset, start + offset);
          if (!bytesRead) throw changed();
          offset += bytesRead;
        }
        if (!sameStamp(await file.stat())) throw changed();
        return bytes.buffer;
      } finally {
        await file.close();
      }
    }
    const changed = () => Object.assign(Error('文件仍在下载或正在写入，下次刷新会重试'), {code:'EAGAIN'});
    const sameStamp = current => current.size === stamp.size && current.mtimeMs === stamp.mtimeMs && current.ino === stamp.ino && current.dev === stamp.dev;
    const bound = value => value < 0 ? Math.max(0, stamp.size + value) : Math.min(stamp.size, value);
    return {
      name:relative.split('/').at(-1), webkitRelativePath:prefix + '/' + relative,
      size:stamp.size, lastModified:stamp.mtimeMs,
      arrayBuffer:() => read(0, stamp.size),
      slice(start = 0, end = stamp.size) {
        const from = bound(start);
        return {arrayBuffer:() => read(from, Math.max(from, bound(end)))};
      },
    };
  }
  const original = async (root, relative) => localFile(root, relative, path.basename(root), await files.stat(await resolve(root, relative)));
  return {authorize, check, resolve, scan, original, fileURL:async (root, relative) => url.pathToFileURL(await resolve(root, relative)).href};
}

export async function materialize(file, type = '') {
  return new File([await file.arrayBuffer()], file.name, {type, lastModified:file.lastModified});
}
