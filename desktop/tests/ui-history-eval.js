(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  // switch to sessions view
  document.querySelector('.ab-btn[data-view="sessions"]').click();
  await sleep(700);
  out.sessionItems = [...document.querySelectorAll('#sessions-list .session-item')].map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 80));
  const first = document.querySelector('#sessions-list .session-item');
  if (first) {
    first.click();
    await sleep(700);
  }
  out.historyBannerVisible = !document.querySelector('#history-banner').classList.contains('hidden');
  out.historyInfo = document.querySelector('#history-info').textContent;
  out.historyMessages = [...document.querySelectorAll('#history-messages > *')].map((e) => ({
    cls: e.className,
    text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 100),
  }));
  out.historyToolCards = document.querySelectorAll('#history-messages .tool-card').length;
  out.composerDisabled = document.querySelector('#composer-input').disabled;
  // back to live
  document.querySelector('#btn-back-history').click();
  await sleep(300);
  out.backToLive = document.querySelector('#history-messages').classList.contains('hidden') && !document.querySelector('#messages').classList.contains('hidden');
  return out;
})();
