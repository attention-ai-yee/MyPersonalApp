import type { File as ExpoFile } from 'expo-file-system';

function getFs(): typeof import('expo-file-system') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-file-system') as typeof import('expo-file-system');
  } catch {
    throw new Error('当前安装包不支持本地附件文件系统，请安装 Build 4 IPA 后使用。');
  }
}

export function noteAttachment(line: string) {
  const match = /^\[([^\]\n]+)\]\(note-file:([a-z0-9-]+(?:\.[a-z0-9]+)?)\)$/i.exec(line);
  if (!match) return null;
  const { File, Paths } = getFs();
  return { name: match[1], file: new File(Paths.document, 'shared-notes', match[2]) };
}

export function newNoteFile(name: string) {
  const { Directory, File, Paths } = getFs();
  const folder = new Directory(Paths.document, 'shared-notes');
  folder.create({ idempotent: true, intermediates: true });
  const ext = name.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? '';
  const key = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + ext;
  return { file: new File(folder, key), link: '[' + name.replace(/[\]\r\n]/g, ' ') + '](note-file:' + key + ')' };
}

export async function exportNoteFiles(content: string) {
  if (!content.includes('](note-file:')) return content;
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; ++i) {
    const item = noteAttachment(lines[i]);
    if (item) lines[i] = '[' + item.name + '](data:application/octet-stream;base64,' + await item.file.base64() + ')';
  }
  return lines.join('\n');
}

export async function importNoteFiles(content: string, created: ExpoFile[]) {
  if (!content.includes('](data:application/octet-stream;base64,')) return content;
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; ++i) {
    const match = /^\[([^\]\n]+)\]\(data:application\/octet-stream;base64,([A-Za-z0-9+/]*={0,2})\)$/.exec(lines[i]);
    if (!match) continue;
    const { file, link } = newNoteFile(match[1]);
    created.push(file);
    await file.write(match[2], { encoding: 'base64' });
    lines[i] = link;
  }
  return lines.join('\n');
}
