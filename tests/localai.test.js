// Локальный ИИ: поиск моделей .gguf (как их раскладывают Bionic / LM Studio) и аргументы запуска llama-server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engine = require('../src/modules/localai/engine');

function fakeFile(file, mb) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  fs.ftruncateSync(fd, mb * 1024 * 1024); // разреженный файл нужного размера
  fs.closeSync(fd);
}

test('поиск моделей: структура LM Studio, проектор картинок, недокачанные и мелкие файлы пропускаются', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'localai-'));
  try {
    const big = path.join(tmp, 'huihui-ai', 'Qwen-27B-GGUF', 'Qwen-27B-Q3.gguf');
    fakeFile(big, 120);
    fakeFile(path.join(tmp, 'huihui-ai', 'Qwen-27B-GGUF', 'mmproj-model-bf16.gguf'), 60);
    fakeFile(path.join(tmp, 'small', 'Qwen-8B-Q4.gguf'), 70);
    fakeFile(path.join(tmp, 'dl', 'downloading_bionic_X.gguf.part'), 80);
    fakeFile(path.join(tmp, 'tiny', 'vocab.gguf'), 1);
    const found = engine.scan([tmp]).filter((m) => m.path.startsWith(tmp));
    assert.deepStrictEqual(found.map((m) => m.name), ['Qwen-8B-Q4', 'Qwen-27B-Q3']); // от меньшей к большей
    assert.strictEqual(found[1].mmproj, path.join(tmp, 'huihui-ai', 'Qwen-27B-GGUF', 'mmproj-model-bf16.gguf'));
    assert.strictEqual(found[0].mmproj, '');
    assert.ok(engine.modelDirs([tmp]).includes(path.normalize(tmp)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('аргументы llama-server: модель, локальный адрес, контекст, без размышлений, проектор', () => {
  assert.deepStrictEqual(engine.args({ model: 'C:\\m.gguf', ctx: 8192, think: false, port: 5000 }),
    ['-m', 'C:\\m.gguf', '--host', '127.0.0.1', '--port', '5000', '-c', '8192', '--reasoning-budget', '0']);
  assert.deepStrictEqual(engine.args({ model: 'm.gguf', mmproj: 'p.gguf', ctx: 4096, think: true, port: 1 }),
    ['-m', 'm.gguf', '--host', '127.0.0.1', '--port', '1', '-c', '4096', '--mmproj', 'p.gguf']);
});

test('выбор сборки llama.cpp: релизы-«пререлизы» подходят, черновики и неполные — нет', () => {
  const rel = (tag, extra = {}, names = []) => ({ tag_name: tag, prerelease: true, draft: false, ...extra, assets: names.map((name) => ({ name })) });
  const list = [
    rel('b3', { draft: true }, ['llama-b3-bin-win-vulkan-x64.zip']),
    rel('b2', {}, ['llama-b2-bin-win-cpu-x64.zip']), // ещё не все файлы выложены
    rel('b1', {}, ['llama-b1-bin-win-vulkan-x64.zip', 'llama-b1-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip']),
  ];
  assert.strictEqual(engine.pickRelease(list, 'vulkan').tag_name, 'b1');
  assert.strictEqual(engine.pickRelease(list, 'cuda').tag_name, 'b1');
  assert.strictEqual(engine.pickRelease(list, 'cpu').tag_name, 'b2');
  assert.strictEqual(engine.pickRelease([], 'vulkan'), undefined);
});

test('без запущенной модели — понятная ошибка, адреса нет', async () => {
  assert.strictEqual(engine.running(), false);
  assert.strictEqual(engine.endpoint(), '');
  await assert.rejects(engine.chat([{ role: 'user', content: 'hi' }]), /не запущен/);
});
