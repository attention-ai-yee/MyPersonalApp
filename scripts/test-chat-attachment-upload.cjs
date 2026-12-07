const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Run the app's upload entry point without an iOS simulator. Substitute only
// the platform modules and transport, keeping the request and receipt handling.
function loadUpload(platform, fileSystem, fetch) {
  const filename = path.join(__dirname, '../src/db/chat-attachments.ts');
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, AbortController, FormData, setTimeout, clearTimeout, fetch,
    require(id) {
      if (id === 'react-native') return { Platform: { OS: platform } };
      if (id === 'expo-file-system') return fileSystem;
      throw Error('Unexpected module: ' + id);
    },
  }, { filename });
  return exports.uploadChatFile;
}

const cfg = { url: 'https://example.test/agent/', token: 'test' };

test('iOS photos and documents upload from their picker URI with the selected name', async () => {
  for (const [name, type] of [['照片.jpg', 'image/jpeg'], ['计划.pdf', 'application/pdf']]) {
    const draft = { name, type, uri: 'file:///cache/picker-copy' };
    let calls = 0;
    class NativeFile {
      constructor(uri) { assert.equal(uri, draft.uri); }
      async upload(url, opts) {
        calls++;
        assert.equal(url, 'https://example.test/agent/api/files');
        assert.equal(opts.uploadType, 1);
        assert.equal(opts.fieldName, 'file');
        assert.equal(opts.mimeType, type);
        assert.equal(opts.parameters.display_name, name);
        assert.equal(opts.headers.Authorization, 'Bearer test');
        return { status: 200, body: '{"file":{"id":"accepted"}}' };
      }
    }
    const upload = loadUpload('ios', { File: NativeFile, UploadType: { MULTIPART: 1 } },
      () => assert.fail('Expo fetch cannot serialize URI descriptors as FormData'));
    assert.equal(await upload(cfg, draft), 'accepted');
    assert.equal(await upload(cfg, draft), 'accepted');
    assert.equal(calls, 1);
  }
});

test('web keeps the original browser file in the multipart request', async () => {
  const file = new File(['content'], '资料.txt', { type: 'text/plain' });
  const upload = loadUpload('web', undefined, async (_url, options) => {
    const part = options.body.get('file');
    assert.equal(part.name, file.name);
    assert.equal(await part.text(), 'content');
    return Response.json({ file: { id: 'web-file' } });
  });
  assert.equal(await upload(cfg, { file, name: file.name, type: file.type }), 'web-file');
});
