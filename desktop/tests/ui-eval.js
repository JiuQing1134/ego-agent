(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, timeout = 45000, label = '') => {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(200);
    }
    throw new Error('timeout: ' + label);
  };
  const out = {};

  // 1. Explorer: expand src, open utils.js
  const rows = () => [...document.querySelectorAll('#tree .tree-row')];
  const srcRow = rows().find((r) => r.textContent.trim().endsWith('src'));
  if (srcRow) {
    srcRow.click();
    await sleep(500);
  }
  out.treeAfterExpand = rows().map((r) => r.textContent.trim());
  const utilsRow = rows().find((r) => r.textContent.trim().endsWith('utils.js'));
  if (utilsRow) {
    utilsRow.click();
    await waitFor(() => document.querySelector('.tab.active'), 5000, 'tab open');
    await sleep(400);
  }
  out.activeTab = document.querySelector('.tab.active')?.textContent.trim();
  out.editorLines = document.querySelectorAll('.cm-line').length;
  out.editorText = (document.querySelector('.cm-content')?.innerText || '').slice(0, 120);

  // 2. Settings modal sanity
  document.querySelector('#tb-settings').click();
  await sleep(250);
  out.settingsModel = document.querySelector('#set-model').value;
  out.settingsKeyHint = document.querySelector('#set-key-hint').textContent;
  document.querySelector('#settings-cancel').click();
  await sleep(150);

  // 3. Chat with the real agent
  const input = document.querySelector('#composer-input');
  input.value = '新建 test/utils.test.mjs，用 node:test 为 src/utils.js 的 add 和 greet 写单元测试，运行 node --test 确认通过，最后用一两句话汇报。';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#btn-send').click();
  await sleep(500);
  out.runningStarted = document.querySelector('#chat-status').textContent;
  await waitFor(
    () =>
      !document.querySelector('#btn-send').classList.contains('hidden') &&
      document.querySelector('#chat-status').textContent !== '运行中…',
    120000,
    'chat finish',
  );
  await sleep(600);

  out.messages = [...document.querySelectorAll('#messages > *')].map((e) => ({
    cls: e.className,
    text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 180),
  }));
  out.toolCards = [...document.querySelectorAll('#messages .tool-card')].map((e) => ({
    cls: e.className,
    name: e.querySelector('.tool-name')?.textContent,
    summary: e.querySelector('.tool-summary')?.textContent,
    status: e.querySelector('.tool-status')?.textContent.trim(),
  }));
  out.status = {
    tokens: document.querySelector('#st-tokens').textContent,
    cache: document.querySelector('#st-cache').textContent,
    server: document.querySelector('#st-server').textContent,
    session: document.querySelector('#st-session').textContent,
  };

  // 4. Sessions history
  document.querySelector('.ab-btn[data-view="sessions"]').click();
  await sleep(600);
  out.sessions = [...document.querySelectorAll('#sessions-list .session-title')].map((e) => e.textContent).slice(0, 5);

  // 5. Back to explorer for the screenshot
  document.querySelector('.ab-btn[data-view="explorer"]').click();
  await sleep(300);
  return out;
})();
