(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  document.querySelector('#tb-settings').click();
  await sleep(450);
  const sel = $('#set-provider');
  const out = {
    options: [...sel.options].map((o) => o.value),
    labels: [...sel.options].map((o) => o.textContent),
    initial: {
      provider: sel.value,
      apiFormat: $('#set-apiformat').value,
      model: $('#set-model').value,
      baseURL: $('#set-baseurl').value,
    },
  };
  const pick = async (id) => {
    sel.value = id;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(120);
    return {
      apiFormat: $('#set-apiformat').value,
      model: $('#set-model').value,
      baseURL: $('#set-baseurl').value,
      keyHint: $('#set-key-hint').textContent,
    };
  };
  out.anthropic = await pick('anthropic');
  out.openai = await pick('openai');
  out.openrouter = await pick('openrouter');
  out.custom = await pick('custom');
  // restore and close without saving
  sel.value = out.initial.provider;
  $('#set-apiformat').value = out.initial.apiFormat;
  $('#settings-cancel').click();
  await sleep(150);
  return out;
})();
