import type { File as ExpoFile } from 'expo-file-system';
import { createNote } from './database';
import type { DraftFile } from './chat-attachments';

import { newNoteFile } from './note-files';

export async function saveSharedNote(text: string, files: DraftFile[]) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { File } = require('expo-file-system') as typeof import('expo-file-system');
  const lines = text ? [text] : [];
  const copied: ExpoFile[] = [];
  try {
    for (const item of files) {
      if (!item.uri) throw new Error('无法读取分享的文件');
      const source = new File(item.uri);
      if (item.type.startsWith('image/')) {
        lines.push('![图片](data:' + item.type + ';base64,' + await source.base64() + ')');
      } else {
        const { file, link } = newNoteFile(item.name);
        copied.push(file);
        await source.copy(file);
        lines.push(link);
      }
    }
    return await createNote({ title: text.trim().split('\n')[0]?.slice(0,64) || files[0]?.name || '分享的内容',
      content: lines.join('\n\n'), tag: '备忘' });
  } catch (err) {
    for (const file of copied) if (file.exists) file.delete();
    throw err;
  }
}
