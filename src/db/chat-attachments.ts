import { Platform } from 'react-native';
import type { BridgeConfig } from './bridge-client';

export type AttachmentKind = 'photo' | 'file';
export type DraftFile = { name: string; type: string; uri?: string; file?: File; uploadedId?: string };

export async function pickChatFiles(kind: AttachmentKind): Promise<DraftFile[]> {
  if (Platform.OS === 'web') {
    return new Promise(resolve => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      if (kind === 'photo') input.accept = 'image/*';
      input.onchange = () => resolve(Array.from(input.files ?? [], file => ({ name: file.name, type: file.type, file })));
      input.oncancel = () => resolve([]);
      input.click();
    });
  }
  if (kind === 'photo') {
    const picker = require('expo-image-picker') as typeof import('expo-image-picker');
    const result = await picker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, quality: 1 });
    return (result.assets ?? []).map(a => ({
      uri: a.uri, name: a.fileName || a.uri.split('/').pop() || '照片.jpg', type: a.mimeType || 'image/jpeg',
    }));
  }
  const fs = require('expo-file-system') as typeof import('expo-file-system');
  const result = await fs.File.pickFileAsync({ multipleFiles: true });
  return (result.result ?? []).map(f => ({ uri: f.uri, name: f.name, type: f.type || 'application/octet-stream' }));
}

export async function uploadChatFile(cfg: BridgeConfig, file: DraftFile): Promise<string> {
  if (file.uploadedId) return file.uploadedId;
  const url = cfg.url.replace(/\/+$/, '') + '/api/files';
  const headers = { Authorization: 'Bearer ' + cfg.token, 'ngrok-skip-browser-warning': 'true' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    let status: number;
    let body: string;
    if (file.file) {
      const form = new FormData();
      form.append('file', file.file, file.name);
      const response = await fetch(url, { method: 'POST', headers, body: form, signal: controller.signal });
      status = response.status;
      body = await response.text();
    } else {
      if (!file.uri) throw new Error('无法读取附件，请重新选择：' + file.name);
      const fs = require('expo-file-system') as typeof import('expo-file-system');
      const response = await new fs.File(file.uri).upload(url, {
        httpMethod: 'POST', uploadType: fs.UploadType.MULTIPART, fieldName: 'file',
        mimeType: file.type, parameters: { display_name: file.name }, headers, signal: controller.signal,
      });
      status = response.status;
      body = response.body;
    }
    if (status < 200 || status >= 300) throw new Error('附件上传失败：' + file.name + '（HTTP ' + status + '）');
    const result = JSON.parse(body);
    if (!result.file?.id) throw new Error('Agent 未确认收到附件：' + file.name);
    file.uploadedId = result.file.id;
    return result.file.id;
  } finally {
    clearTimeout(timer);
  }
}
