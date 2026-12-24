(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, timeout = 15000, label = '') => {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(200);
    }
    throw new Error('timeout: ' + label);
  };
  const info = () => document.querySelector('#cli-info').innerText.replace(/\s+/g, ' ').trim();
  const btn = () => document.querySelector('#btn-cli');
  document.querySelector('#tb-settings').click();
  await waitFor(() => info().includes('状态'), 5000, 'cli status loaded');
  const out = { before: info(), btnBefore: btn().textContent };
  if (out.before.includes('已安装')) {
    btn().click();
    await waitFor(() => !info().includes('已安装'), 15000, 'cli uninstalled');
  }
  out.after = info();
  out.btnAfter = btn().textContent;
  return out;
})();
