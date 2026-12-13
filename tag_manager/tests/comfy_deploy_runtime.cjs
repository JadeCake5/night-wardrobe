// 直接执行生产页面脚本，仅替换自动初始化；不依赖浏览器模拟库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const nodes = new Map();
class Node {
  constructor() {
    this.value = '';
    this.textContent = '';
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.events = new Map();
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.lastElementChild = { textContent: '' };
  }
  querySelector(sel) { return getNode(sel); }
  querySelectorAll() { return []; }
  addEventListener(event, fn) { this.events.set(event, fn); }
  removeEventListener(event) { this.events.delete(event); }
  setAttribute() {}
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  remove() {}
  click() {}
  close() { this.open = false; }
  showModal() { this.open = true; }
}
function getNode(sel) {
  if (!nodes.has(sel)) nodes.set(sel, new Node());
  return nodes.get(sel);
}
const root = new Node();
const timers = new Map();
let nextTimer = 1;
const sources = [];
class EventSource {
  constructor(url) { this.url = url; this.events = new Map(); this.closed = false; sources.push(this); }
  addEventListener(event, fn) { this.events.set(event, fn); }
  close() { this.closed = true; }
  fire(event, data) { return this.events.get(event)?.({ data: JSON.stringify(data) }); }
}
const document = new Node();
document.getElementById = () => root;
document.createElement = () => new Node();
document.createTextNode = text => text;
document.createDocumentFragment = () => new Node();
document.body = new Node();
const revoked = [];
class LocalURL extends URL {}
LocalURL.createObjectURL = () => 'blob:本地测试';
LocalURL.revokeObjectURL = url => revoked.push(url);
const sandbox = {
  document, EventSource, URL: LocalURL, URLSearchParams, AbortController, DOMException,
  FormData, Blob, XMLHttpRequest: { DONE: 4 },
  location: { href: 'http://127.0.0.1/comfy-deploy', search: '' },
  sessionStorage: { getItem() { return null; }, setItem() {} },
  history: { replaceState() {} },
  navigator: { clipboard: { async writeText() {} } },
  setTimeout(fn) { const id = nextTimer++; timers.set(id, fn); return id; },
  clearTimeout(id) { timers.delete(id); },
};
sandbox.window = sandbox;
let fetchCalls = [];
let responder = async () => ({});
sandbox.fetch = async (url, options) => {
  fetchCalls.push({ url, options });
  return { ok: true, json: () => responder(url, options) };
};
const template = fs.readFileSync(process.argv[2], 'utf8');
const script = template.match(/<script>([\s\S]*?)<\/script>/)[1];
const marker = script.indexOf('  // 页面初始化');
assert.ok(marker > 0, '必须找到生产脚本初始化边界');
vm.runInNewContext(script.slice(0, marker) + `
  globalThis.cd = { state, q, apiFetch, loadSourceAndBackups, saveRawSource,
    attachJobLogStream, startAppLogStream, deferPageTask, loadSelectedScriptData };
})();`, sandbox);

(async () => {
  const { cd } = sandbox;
  const s = cd.state;
  s.scripts = [{ id: 1, app_name: 'demo-app', name: '测试脚本', file_exists: true }];
  s.selectedScriptId = 1;
  s.fileHash = '可视化旧版本';
  s.fileMtime = 1;
  responder = async url => url.endsWith('/source')
    ? { source: 'GPU_TYPE = "L4"\r\n', file_hash: '源码新版本', file_mtime: 2, syntax_ok: true }
    : { backups: [] };
  await cd.loadSourceAndBackups();
  assert.equal(s.fileHash, '可视化旧版本', '打开源码不得更新可视化草稿的版本');
  assert.equal(s.sourceFileHash, '源码新版本');

  let finishSave;
  responder = async (_url, options) => {
    if (options.method === 'PUT') return new Promise(resolve => { finishSave = resolve; });
    return { backups: [] };
  };
  cd.q('[data-cd-source-editor]').value = 'GPU_TYPE = "H100"\n';
  const saving = cd.saveRawSource();
  await new Promise(resolve => setImmediate(resolve));
  const payload = JSON.parse(fetchCalls.at(-1).options.body);
  assert.equal(payload.expected_hash, '源码新版本');
  assert.equal(payload.source, 'GPU_TYPE = "H100"\r\n', '源码保存保留原 CRLF');
  cd.q('[data-cd-source-editor]').value += '# 保存期间继续输入\n';
  finishSave({ file_hash: '已保存版本', file_mtime: 3 });
  await saving;
  assert.ok(cd.q('[data-cd-source-editor]').value.includes('保存期间继续输入'));
  assert.equal(s.sourceText, 'GPU_TYPE = "H100"\r\n');

  cd.attachJobLogStream(11);
  const jobStream = sources.at(-1);
  jobStream.onerror();
  assert.equal(jobStream.closed, false, '短暂断网应交由 EventSource 自动重连');
  jobStream.fire('log', { seq: 1, line: '首条日志' });
  jobStream.fire('log', { seq: 1, line: '首条日志' });
  assert.equal(s.logLines.length, 1, '重连回放不得重复追加日志');
  cd.startAppLogStream();
  const appStream = sources.at(-1);
  assert.equal(jobStream.closed, true, '切换通道应关闭旧连接');
  appStream.onerror();
  assert.equal(appStream.closed, false);

  cd.deferPageTask(() => assert.fail('切页后的延迟回调不得执行'), 1000);
  s.objectUrls.add('blob:待回收');
  let aborted = false;
  s.activeXhrs.add({ readyState: 1, abort() { aborted = true; } });
  const controller = new AbortController();
  s.activeControllers.add(controller);
  s.pollTimer = sandbox.setTimeout(() => {}, 3000);
  sandbox.clearTimeout(s.toastTimer);
  s.toastTimer = sandbox.setTimeout(() => {}, 3000);
  sandbox.__wardrobePageCleanup();
  assert.equal(timers.size, 0, '必须清理全部定时器');
  assert.equal(appStream.closed, true);
  assert.equal(aborted, true);
  assert.equal(controller.signal.aborted, true);
  assert.equal(document.events.size, 0, '必须清理全局文档监听器');
  assert.deepEqual(revoked, ['blob:待回收']);
  const calls = fetchCalls.length;
  await assert.rejects(cd.apiFetch('/不得再请求'), { name: 'AbortError' });
  assert.equal(fetchCalls.length, calls);
  await jobStream.fire('done', { job: { id: 11 } });
  assert.equal(fetchCalls.length, calls, '过期事件不得启动新请求');
  console.log('前端运行验收通过：版本隔离、CRLF、保存竞态、SSE 重连和 SPA 全资源清理');
})().catch(error => { console.error(error); process.exitCode = 1; });
