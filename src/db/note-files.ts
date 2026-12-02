import { Directory, File, Paths } from 'expo-file-system';

export function noteAttachment(line: string) {
  const match = /^\[([^\]\n]+)\]\(note-file:([a-z0-9-]+(?:\.[a-z0-9]+)?)\)$/i.exec(line);
  return match ? { name: match[1], file: new File(Paths.document, 'shared-notes', match[2]) } : null;
}

export function newNoteFile(name: string) {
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

export async function importNoteFiles(content: string, created: File[]) {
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
