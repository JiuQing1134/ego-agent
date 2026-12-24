(() => {
  'use strict';

  const api = window.egoAPI;
  const $ = (id) => document.getElementById(id);

  const state = {
    settings: null,
    workspace: '',
    expanded: new Set(),
    dirCache: new Map(),
    tabs: new Map(),
    tabOrder: [],
    activeTab: null,
    view: 'explorer',
    sessions: [],
    historyTools: [],
    searchOpts: { caseSensitive: false, useRegex: false },
    stats: null,
    server: { ready: false, starting: false, exitCode: null, error: null },
    chat: {
      sessionId: null,
      running: false,
      requestId: null,
      lastAssistantText: '',
      pendingTools: [],
      readOnlyHistory: false,
      historyFile: null,
    },
  };

  let els = {};
  let searchTimer = null;
  let toastTimer = null;

  // ---------------------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------------------

  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const ico = (name, cls = '') => `<svg class="icon ${cls}"><use href="#i-${name}"/></svg>`;

  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

  const extOf = (name) => {
    const i = String(name).lastIndexOf('.');
    return i >= 0 ? String(name).slice(i + 1).toLowerCase() : '';
  };

  const fileExtClass = (name) => {
    const ext = extOf(name);
    const map = { js: 'js', mjs: 'mjs', cjs: 'cjs', ts: 'ts', tsx: 'ts', jsx: 'js', json: 'json', md: 'md', rs: 'rs', css: 'css', html: 'html', py: 'py' };
    return 'ext-' + (map[ext] || 'file');
  };

  const fileIconHtml = (name) => `<span class="file-ic ${fileExtClass(name)}">${ico('files')}</span>`;

  const fmtNum = (n) => {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
    return String(n);
  };

  const fmtTime = (iso) => {
    try {
      const d = new Date(iso);
      const pad = (x) => String(x).padStart(2, '0');
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return '';
    }
  };

  function toast(text) {
    els.toast.textContent = text;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2400);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch {}
    ta.remove();
  }

  function renderMarkdown(text) {
    const parts = String(text ?? '').split(/```/);
    let html = '';
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 0) {
        html += mdInline(parts[i]);
      } else {
        const p = parts[i];
        const nl = p.indexOf('\n');
        const lang = nl >= 0 ? p.slice(0, nl).trim() : '';
        const code = nl >= 0 ? p.slice(nl + 1) : p;
        html += `<div class="code-block"><div class="code-head"><span>${esc(lang || 'code')}</span><button class="copy-btn" data-code="${encodeURIComponent(code)}">复制</button></div><pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`;
      }
    }
    return html;
  }

  function mdInline(s) {
    let h = esc(s);
    h = h.replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>');
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/^### (.*)$/gm, '<div class="md-h3">$1</div>');
    h = h.replace(/^## (.*)$/gm, '<div class="md-h2">$1</div>');
    h = h.replace(/^# (.*)$/gm, '<div class="md-h1">$1</div>');
    h = h.replace(/^(\s*)[-*] (.*)$/gm, '$1• $2');
    h = h.replace(/\n/g, '<br>');
    return h;
  }

  // ---------------------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    els = {
      tbOpen: $('tb-open'), tbNewchat: $('tb-newchat'), tbSettings: $('tb-settings'), tbTitle: $('tb-title'),
      btnToggleSidebar: $('btn-toggle-sidebar'), btnToggleChat: $('btn-toggle-chat'),
      abChat: $('ab-chat'), abSettings: $('ab-settings'),
      sideTitle: $('side-title'), sideRefresh: $('side-refresh'),
      panelExplorer: $('panel-explorer'), panelSearch: $('panel-search'), panelSessions: $('panel-sessions'),
      tree: $('tree'), searchInput: $('search-input'), optCase: $('opt-case'), optRegex: $('opt-regex'),
      searchSummary: $('search-summary'), searchResults: $('search-results'), sessionsList: $('sessions-list'),
      tabs: $('tabs'), welcome: $('welcome'), editorContainer: $('editor-container'),
      wOpen: $('w-open'), wNewchat: $('w-newchat'), wSettings: $('w-settings'),
      chatStatus: $('chat-status'), btnNewchat: $('btn-newchat'), historyBanner: $('history-banner'),
      historyInfo: $('history-info'), btnBackHistory: $('btn-back-history'),
      messages: $('messages'), historyMessages: $('history-messages'),
      composerInput: $('composer-input'), composerHint: $('composer-hint'),
      btnStop: $('btn-stop'), btnSend: $('btn-send'),
      stWs: $('st-ws'), stFiles: $('st-files'), stDot: $('st-dot'), stServer: $('st-server'),
      stModel: $('st-model'), stTokens: $('st-tokens'), stCache: $('st-cache'), stSession: $('st-session'),
      settingsModal: $('settings-modal'), settingsClose: $('settings-close'),
      setProvider: $('set-provider'), setApiFormat: $('set-apiformat'),
      setModel: $('set-model'), setBaseurl: $('set-baseurl'), setApikey: $('set-apikey'),
      setKeyHint: $('set-key-hint'), setNote: $('set-note'),
      cliInfo: $('cli-info'), btnCli: $('btn-cli'),
      settingsCancel: $('settings-cancel'), settingsSave: $('settings-save'),
      toast: $('toast'),
    };

    bindUiEvents();
    bindAgentEvents();

    try {
      state.settings = await api.getSettings();
    } catch (e) {
      toast('读取设置失败: ' + e.message);
    }
    populateProviderSelect();

    EgoEditor.init({
      parent: els.editorContainer,
      onChange: onEditorChange,
    });

    renderWelcomeChat();
    updateSettingsUI();
    updateChatComposerState();
    updateStatus();

    await loadSessions();
    if (state.settings && state.settings.workspace) {
      await loadWorkspace(state.settings.workspace);
    } else {
      renderTree();
    }
  }

  // ---------------------------------------------------------------------------------------
  // UI events
  // ---------------------------------------------------------------------------------------

  function bindUiEvents() {
    els.tbOpen.addEventListener('click', openFolder);
    els.wOpen.addEventListener('click', openFolder);
    els.stWs.addEventListener('click', openFolder);
    els.tbNewchat.addEventListener('click', () => newChat());
    els.wNewchat.addEventListener('click', () => newChat());
    els.btnNewchat.addEventListener('click', () => newChat());
    els.tbSettings.addEventListener('click', openSettings);
    els.wSettings.addEventListener('click', openSettings);
    els.abSettings.addEventListener('click', openSettings);

    els.btnToggleSidebar.addEventListener('click', toggleSidebar);
    els.btnToggleChat.addEventListener('click', toggleChatPanel);
    els.abChat.addEventListener('click', () => {
      document.body.classList.remove('chat-collapsed');
      if (state.chat.readOnlyHistory) exitHistory();
      els.composerInput.focus();
    });

    document.querySelectorAll('.ab-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => setView(btn.dataset.view));
    });

    els.sideRefresh.addEventListener('click', onSideRefresh);

    els.searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 280);
    });
    els.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(searchTimer);
        runSearch();
      }
    });
    els.optCase.addEventListener('click', () => {
      state.searchOpts.caseSensitive = !state.searchOpts.caseSensitive;
      els.optCase.classList.toggle('active', state.searchOpts.caseSensitive);
      runSearch();
    });
    els.optRegex.addEventListener('click', () => {
      state.searchOpts.useRegex = !state.searchOpts.useRegex;
      els.optRegex.classList.toggle('active', state.searchOpts.useRegex);
      runSearch();
    });

    els.btnBackHistory.addEventListener('click', exitHistory);

    els.btnSend.addEventListener('click', sendMessage);
    els.btnStop.addEventListener('click', stopRun);
    els.composerInput.addEventListener('input', autoGrow);
    els.composerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    // settings modal
    els.settingsClose.addEventListener('click', closeSettings);
    els.settingsCancel.addEventListener('click', closeSettings);
    els.settingsSave.addEventListener('click', saveSettings);
    els.setProvider.addEventListener('change', onProviderChange);
    els.btnCli.addEventListener('click', toggleCli);
    els.settingsModal.addEventListener('mousedown', (e) => {
      if (e.target === els.settingsModal) closeSettings();
    });

    // copy buttons inside messages
    document.addEventListener('click', async (e) => {
      const btn = e.target.closest('.copy-btn');
      if (!btn) return;
      try {
        await copyText(decodeURIComponent(btn.dataset.code || ''));
        btn.textContent = '已复制';
        setTimeout(() => (btn.textContent = '复制'), 1200);
      } catch {}
    });

    // shortcuts
    window.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && !e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 's') {
          e.preventDefault();
          saveActiveTab();
        } else if (k === 'b') {
          e.preventDefault();
          toggleSidebar();
        } else if (k === 'o') {
          e.preventDefault();
          openFolder();
        } else if (k === ',') {
          e.preventDefault();
          openSettings();
        }
      }
      if (e.key === 'Escape' && !els.settingsModal.classList.contains('hidden')) closeSettings();
    });
  }

  function toggleSidebar() {
    document.body.classList.toggle('sidebar-collapsed');
    updateActivity();
  }

  function toggleChatPanel() {
    document.body.classList.toggle('chat-collapsed');
  }

  function setView(view) {
    const collapsed = document.body.classList.contains('sidebar-collapsed');
    if (state.view === view && !collapsed) {
      document.body.classList.add('sidebar-collapsed');
      updateActivity();
      return;
    }
    state.view = view;
    document.body.classList.remove('sidebar-collapsed');
    els.sideTitle.textContent = { explorer: '资源管理器', search: '搜索', sessions: '会话历史' }[view];
    els.panelExplorer.classList.toggle('hidden', view !== 'explorer');
    els.panelSearch.classList.toggle('hidden', view !== 'search');
    els.panelSessions.classList.toggle('hidden', view !== 'sessions');
    updateActivity();
    if (view === 'sessions') loadSessions();
    if (view === 'search') els.searchInput.focus();
  }

  function updateActivity() {
    const collapsed = document.body.classList.contains('sidebar-collapsed');
    document.querySelectorAll('.ab-btn[data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === state.view && !collapsed);
    });
  }

  async function onSideRefresh() {
    if (state.view === 'explorer') {
      if (!state.workspace) return;
      state.dirCache.clear();
      await refreshDir(state.workspace);
      renderTree();
    } else if (state.view === 'search') {
      runSearch();
    } else if (state.view === 'sessions') {
      loadSessions();
    }
  }

  // ---------------------------------------------------------------------------------------
  // Workspace / explorer
  // ---------------------------------------------------------------------------------------

  async function openFolder() {
    try {
      const folder = await api.openFolder();
      if (!folder) return;
      if (state.settings) state.settings.workspace = folder;
      await loadWorkspace(folder);
    } catch (e) {
      toast('打开文件夹失败: ' + e.message);
    }
  }

  async function refreshDir(dir) {
    const entries = await api.readDir(dir);
    state.dirCache.set(dir, entries);
    return entries;
  }

  async function loadWorkspace(dir) {
    state.workspace = dir;
    state.expanded.clear();
    state.dirCache.clear();
    state.tabs.clear();
    state.tabOrder = [];
    state.activeTab = null;
    EgoEditor.setDoc('', '');
    newChat({ silent: true });
    renderTabs();
    showWelcomeEditor();
    await refreshDir(dir);
    state.expanded.add(dir);
    renderTree();
    els.searchInput.value = '';
    els.searchResults.innerHTML = '';
    els.searchSummary.textContent = '';
    updateStatus();
  }

  function renderTree() {
    els.tree.innerHTML = '';
    if (!state.workspace) {
      const d = document.createElement('div');
      d.className = 'empty-hint';
      d.innerHTML = '尚未打开文件夹。<br />打开一个工作区后，agent 的读写与命令都会在其中执行。';
      const b = document.createElement('button');
      b.className = 'wbtn primary';
      b.style.width = 'auto';
      b.textContent = '打开文件夹';
      b.addEventListener('click', openFolder);
      d.appendChild(b);
      els.tree.appendChild(d);
      return;
    }
    const root = {
      name: baseName(state.workspace),
      path: state.workspace,
      isDir: true,
    };
    els.tree.appendChild(buildTreeNode(root, 0, true));
  }

  function buildTreeNode(entry, depth, isRoot = false) {
    const wrap = document.createElement('div');
    wrap.className = 'tree-node';
    const row = document.createElement('div');
    row.className = 'tree-row';
    if (!entry.isDir && state.activeTab === entry.path) row.classList.add('selected');
    row.style.paddingLeft = 8 + depth * 12 + 'px';

    const expanded = isRoot || state.expanded.has(entry.path);
    const twisty = document.createElement('span');
    twisty.className = 'twisty' + (expanded ? ' open' : '');
    twisty.innerHTML = ico('chevron');
    if (!entry.isDir) twisty.style.visibility = 'hidden';

    const ic = document.createElement('span');
    ic.className = 'file-ic ' + (entry.isDir ? 'ext-folder' : fileExtClass(entry.name).replace('ext-', 'ext-'));
    ic.innerHTML = ico(entry.isDir ? 'folder' : 'files');

    const label = document.createElement('span');
    label.className = 'tree-label';
    label.textContent = entry.name;
    label.title = entry.path;

    row.append(twisty, ic, label);
    row.addEventListener('click', () => {
      if (entry.isDir) toggleDir(entry.path);
      else openFile(entry.path, entry.name);
    });
    wrap.appendChild(row);

    if (entry.isDir && expanded) {
      const children = state.dirCache.get(entry.path) || [];
      const box = document.createElement('div');
      box.className = 'tree-children';
      for (const child of children) box.appendChild(buildTreeNode(child, depth + 1));
      wrap.appendChild(box);
    }
    return wrap;
  }

  async function toggleDir(dir) {
    if (state.expanded.has(dir)) {
      state.expanded.delete(dir);
      renderTree();
      return;
    }
    state.expanded.add(dir);
    if (!state.dirCache.has(dir)) await refreshDir(dir);
    renderTree();
  }

  // ---------------------------------------------------------------------------------------
  // Editor tabs
  // ---------------------------------------------------------------------------------------

  function activeTabObj() {
    return state.activeTab ? state.tabs.get(state.activeTab) || null : null;
  }

  function showWelcomeEditor() {
    els.welcome.classList.remove('hidden');
    els.editorContainer.classList.add('hidden');
  }

  function showEditorView() {
    els.welcome.classList.add('hidden');
    els.editorContainer.classList.remove('hidden');
  }

  async function openFile(filePath, name) {
    if (state.tabs.has(filePath)) {
      activateTab(filePath);
      return;
    }
    const res = await api.readFile(filePath);
    if (!res.ok) {
      toast(res.error || '无法打开文件');
      return;
    }
    const tab = {
      path: filePath,
      name: name || baseName(filePath),
      content: res.content,
      savedContent: res.content,
      dirty: false,
    };
    state.tabs.set(filePath, tab);
    state.tabOrder.push(filePath);
    activateTab(filePath);
  }

  function activateTab(path) {
    const tab = state.tabs.get(path);
    if (!tab) return;
    state.activeTab = path;
    EgoEditor.setDoc(tab.content, tab.name);
    showEditorView();
    renderTabs();
    renderTree();
    EgoEditor.focus();
  }

  function onEditorChange() {
    const tab = activeTabObj();
    if (!tab) return;
    const content = EgoEditor.getDoc();
    tab.content = content;
    const dirty = content !== tab.savedContent;
    if (dirty !== tab.dirty) {
      tab.dirty = dirty;
      renderTabs();
    }
  }

  function renderTabs() {
    els.tabs.innerHTML = '';
    for (const path of state.tabOrder) {
      const tab = state.tabs.get(path);
      if (!tab) continue;
      const el = document.createElement('div');
      el.className = 'tab' + (path === state.activeTab ? ' active' : '');
      el.title = tab.path;
      el.innerHTML = `${fileIconHtml(tab.name)}<span class="tab-name">${esc(tab.name)}</span>${tab.dirty ? '<span class="dirty-dot" title="未保存"></span>' : ''}<button class="tab-close" title="关闭">${ico('close')}</button>`;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.tab-close')) return;
        activateTab(path);
      });
      el.querySelector('.tab-close').addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(path);
      });
      els.tabs.appendChild(el);
    }
    if (state.tabOrder.length === 0) {
      state.activeTab = null;
      showWelcomeEditor();
    }
    updateStatus();
  }

  async function closeTab(path) {
    const tab = state.tabs.get(path);
    if (!tab) return;
    if (tab.dirty) {
      const res = await api.confirm({
        message: `是否保存对 ${tab.name} 的更改？`,
        detail: '如果不保存，你的修改将会丢失。',
        buttons: ['取消', '不保存', '保存'],
        defaultId: 2,
        cancelId: 0,
      });
      if (res === 0) return;
      if (res === 2) {
        const ok = await saveFile(path);
        if (!ok) return;
      }
    }
    state.tabs.delete(path);
    state.tabOrder = state.tabOrder.filter((p) => p !== path);
    if (state.activeTab === path) {
      const next = state.tabOrder.length > 0 ? state.tabOrder[state.tabOrder.length - 1] : null;
      if (next) {
        activateTab(next);
      } else {
        state.activeTab = null;
        EgoEditor.setDoc('', '');
        showWelcomeEditor();
        renderTabs();
        renderTree();
      }
    } else {
      renderTabs();
    }
  }

  async function saveFile(path) {
    const tab = state.tabs.get(path);
    if (!tab) return false;
    const content = path === state.activeTab ? EgoEditor.getDoc() : tab.content;
    const res = await api.writeFile(path, content);
    if (!res.ok) {
      toast('保存失败: ' + res.error);
      return false;
    }
    tab.content = content;
    tab.savedContent = content;
    tab.dirty = false;
    renderTabs();
    return true;
  }

  async function saveActiveTab() {
    const tab = activeTabObj();
    if (!tab) return;
    if (await saveFile(tab.path)) toast(`已保存 ${tab.name}`);
  }

  // ---------------------------------------------------------------------------------------
  // Search
  // ---------------------------------------------------------------------------------------

  async function runSearch() {
    const q = els.searchInput.value;
    if (!q.trim()) {
      els.searchResults.innerHTML = '<div class="empty-hint">输入要在工作区中搜索的文本。</div>';
      els.searchSummary.textContent = '';
      return;
    }
    if (!state.workspace) {
      els.searchResults.innerHTML = '<div class="empty-hint">请先打开一个文件夹。</div>';
      return;
    }
    els.searchResults.innerHTML = '<div class="empty-hint">搜索中…</div>';
    const res = await api.search({
      workspace: state.workspace,
      query: q,
      caseSensitive: state.searchOpts.caseSensitive,
      useRegex: state.searchOpts.useRegex,
    });
    if (!res.ok) {
      els.searchResults.innerHTML = `<div class="empty-hint">${esc(res.error || '搜索失败')}</div>`;
      els.searchSummary.textContent = '';
      return;
    }
    const matches = res.matches || [];
    els.searchSummary.textContent = `${matches.length}${res.truncated ? '+' : ''} 条结果`;
    if (matches.length === 0) {
      els.searchResults.innerHTML = '<div class="empty-hint">没有匹配项。</div>';
      return;
    }
    const groups = new Map();
    for (const m of matches) {
      if (!groups.has(m.file)) groups.set(m.file, []);
      groups.get(m.file).push(m);
    }
    els.searchResults.innerHTML = '';
    for (const [file, list] of groups) {
      const f = document.createElement('div');
      f.className = 'search-file';
      f.innerHTML = `${fileIconHtml(file)}<span class="path">${esc(file)}</span>`;
      f.addEventListener('click', () => openFile(list[0].path, baseName(file)));
      els.searchResults.appendChild(f);
      for (const m of list) {
        const h = document.createElement('div');
        h.className = 'search-hit';
        h.innerHTML = `<span class="ln">${m.line}</span><span class="tx">${esc(m.text)}</span>`;
        h.title = `${file}:${m.line}`;
        h.addEventListener('click', async () => {
          await openFile(m.path, baseName(m.path));
          EgoEditor.gotoLine(m.line);
        });
        els.searchResults.appendChild(h);
      }
    }
  }

  // ---------------------------------------------------------------------------------------
  // Sessions history
  // ---------------------------------------------------------------------------------------

  async function loadSessions() {
    try {
      state.sessions = await api.listSessions();
    } catch {
      state.sessions = [];
    }
    if (state.view === 'sessions') renderSessions();
  }

  function renderSessions() {
    els.sessionsList.innerHTML = '';
    if (!state.sessions || state.sessions.length === 0) {
      els.sessionsList.innerHTML = '<div class="empty-hint">还没有会话记录。发送第一条任务后，这里会出现历史会话。</div>';
      return;
    }
    for (const s of state.sessions) {
      const item = document.createElement('div');
      item.className = 'session-item' + (state.chat.readOnlyHistory && state.chat.historyFile === s.file ? ' active' : '');
      const when = fmtTime(s.updatedAt);
      item.innerHTML = `<div class="session-title">${esc(s.title)}</div><div class="session-meta"><span>${esc(s.model || '')}</span><span>${s.turns} 步</span><span>${esc(when)}</span></div>`;
      item.title = `${s.cwd || ''}\n${s.startedAt || ''}`;
      item.addEventListener('click', () => viewHistory(s));
      els.sessionsList.appendChild(item);
    }
  }

  async function viewHistory(session) {
    const res = await api.readSession(session.file);
    if (!res || !res.ok) {
      toast((res && res.error) || '读取会话失败');
      return;
    }
    document.body.classList.remove('chat-collapsed');
    state.chat.readOnlyHistory = true;
    state.chat.historyFile = session.file;
    state.historyTools = [];
    els.historyMessages.innerHTML = '';
    const meta = res.meta || {};
    els.historyInfo.textContent = `历史会话 · ${session.title} · ${meta.model || session.model || ''} · ${fmtTime(session.updatedAt)}`;
    els.historyBanner.classList.remove('hidden');
    els.messages.classList.add('hidden');
    els.historyMessages.classList.remove('hidden');

    for (const item of res.items) {
      if (item.kind === 'user') {
        addMessage(els.historyMessages, 'user', item.text);
      } else if (item.kind === 'assistant') {
        addMessage(els.historyMessages, 'assistant', item.text);
      } else if (item.kind === 'notice') {
        const n = document.createElement('div');
        n.className = 'notice';
        n.textContent = item.text;
        els.historyMessages.appendChild(n);
      } else if (item.kind === 'tool_call') {
        addToolCardTo(els.historyMessages, state.historyTools, item.name, item.summary, item.id);
        if (item.done) {
          updateToolCardIn(state.historyTools, els.historyMessages, {
            id: item.id,
            name: item.name,
            ok: item.ok,
            content: item.content,
          });
        }
      } else if (item.kind === 'tool_result') {
        updateToolCardIn(state.historyTools, els.historyMessages, {
          id: item.id,
          name: item.name,
          ok: item.ok,
          content: item.content,
        });
      }
    }
    scrollBottom(els.historyMessages);
    renderSessions();
    updateChatComposerState();
    updateStatus();
  }

  function exitHistory() {
    state.chat.readOnlyHistory = false;
    state.chat.historyFile = null;
    els.historyMessages.classList.add('hidden');
    els.messages.classList.remove('hidden');
    els.historyBanner.classList.add('hidden');
    renderSessions();
    updateChatComposerState();
    updateStatus();
  }

  // ---------------------------------------------------------------------------------------
  // Chat: rendering
  // ---------------------------------------------------------------------------------------

  const SUGGESTIONS = [
    '查看这个项目的目录结构，简要总结它是做什么的',
    '在这个项目里找到并修复一个明显的 bug，并运行验证',
    '为最近修改的文件补充单元测试并运行',
  ];

  function renderWelcomeChat() {
    els.historyMessages.classList.add('hidden');
    els.messages.classList.remove('hidden');
    els.historyBanner.classList.add('hidden');
    els.messages.innerHTML = `
      <div class="chat-empty">
        <div class="ce-logo">${ico('spark')}</div>
        <h3>开始一个新任务</h3>
        <p>agent 会读写当前工作区的文件并运行命令</p>
        <div class="suggestions">
          ${SUGGESTIONS.map((s) => `<button class="suggestion" data-prompt="${esc(s)}">${esc(s)}</button>`).join('')}
        </div>
      </div>`;
    els.messages.querySelectorAll('.suggestion').forEach((b) => {
      b.addEventListener('click', () => {
        els.composerInput.value = b.dataset.prompt || b.textContent;
        autoGrow();
        els.composerInput.focus();
      });
    });
  }

  function clearWelcomeChat() {
    const w = els.messages.querySelector('.chat-empty');
    if (w) w.remove();
  }

  function scrollBottom(container) {
    container.scrollTop = container.scrollHeight;
  }

  function addMessage(container, role, text) {
    const empty = container.querySelector('.chat-empty');
    if (empty) empty.remove();
    const el = document.createElement('div');
    el.className = 'msg ' + role;
    if (role === 'assistant') el.innerHTML = renderMarkdown(text);
    else el.textContent = text;
    container.appendChild(el);
    scrollBottom(container);
    return el;
  }

  function addNoticeTo(container, text, level = '') {
    const empty = container.querySelector('.chat-empty');
    if (empty) empty.remove();
    const el = document.createElement('div');
    el.className = 'notice' + (level ? ' ' + level : '');
    el.textContent = text;
    container.appendChild(el);
    scrollBottom(container);
    return el;
  }

  function addToolCardTo(container, pending, name, summary, id = null) {
    const empty = container.querySelector('.chat-empty');
    if (empty) empty.remove();
    const el = document.createElement('div');
    el.className = 'tool-card running';
    el.innerHTML = `<div class="tool-head"><span class="tool-icon">${ico('terminal')}</span><span class="tool-name">${esc(name)}</span><span class="tool-summary">${esc(summary || '')}</span><span class="tool-status"><span class="spinner"></span></span></div><pre class="tool-detail hidden"></pre>`;
    el.querySelector('.tool-head').addEventListener('click', () => {
      const d = el.querySelector('.tool-detail');
      if (d.textContent) d.classList.toggle('hidden');
    });
    container.appendChild(el);
    const entry = { id, name, el, done: false };
    pending.push(entry);
    scrollBottom(container);
    return entry;
  }

  function updateToolCardIn(pending, container, ev) {
    let entry = null;
    if (ev.id) entry = pending.find((t) => t.id === ev.id) || null;
    if (!entry) entry = pending.find((t) => !t.done && t.name === ev.name) || pending.find((t) => !t.done) || null;
    if (!entry) entry = addToolCardTo(container, pending, ev.name, '', ev.id);
    entry.done = true;
    entry.el.classList.remove('running');
    entry.el.classList.add(ev.ok ? 'ok' : 'err');
    const st = entry.el.querySelector('.tool-status');
    if (ev.ok) {
      const ms = ev.ms !== undefined ? `<span>${ev.ms}ms</span>` : '';
      st.innerHTML = `${ico('check')}${ms}`;
    } else {
      st.innerHTML = `${ico('x')}<span>ERROR</span>`;
    }
    const detail = entry.el.querySelector('.tool-detail');
    const content = ev.content || ev.preview || '(无输出)';
    detail.textContent = content;
    if (!ev.ok) detail.classList.remove('hidden');
    scrollBottom(container);
  }

  // ---------------------------------------------------------------------------------------
  // Chat: composer / state
  // ---------------------------------------------------------------------------------------

  function autoGrow() {
    const ta = els.composerInput;
    ta.style.height = 'auto';
    ta.style.height = Math.min(160, Math.max(46, ta.scrollHeight)) + 'px';
  }

  function updateChatComposerState() {
    const history = state.chat.readOnlyHistory;
    const running = state.chat.running;
    els.composerInput.disabled = history || running;
    els.composerInput.placeholder = history ? '正在查看历史会话（只读）' : '描述任务，Enter 发送，Shift+Enter 换行…';
    els.btnSend.classList.toggle('hidden', history || running);
    els.btnStop.classList.toggle('hidden', history || !running);
    els.composerHint.textContent = history
      ? '历史会话只读 · 点击上方“返回当前会话”'
      : running
        ? 'Agent 运行中…'
        : 'Enter 发送 · Shift+Enter 换行';
  }

  function setRunning(running) {
    state.chat.running = running;
    updateChatComposerState();
    updateStatus();
  }

  function newChat({ silent = false } = {}) {
    if (state.chat.running && state.chat.sessionId) {
      api.cancelChat(state.chat.sessionId).catch(() => {});
    }
    state.chat.sessionId = null;
    state.chat.requestId = null;
    state.chat.running = false;
    state.chat.lastAssistantText = '';
    state.chat.pendingTools = [];
    state.chat.readOnlyHistory = false;
    state.chat.historyFile = null;
    state.historyTools = [];
    state.stats = null;
    renderWelcomeChat();
    updateChatComposerState();
    updateStatus();
    if (!silent) {
      document.body.classList.remove('chat-collapsed');
      els.composerInput.focus();
    }
  }

  async function sendMessage() {
    if (state.chat.running) return;
    if (state.chat.readOnlyHistory) exitHistory();
    if (!state.workspace) {
      toast('请先打开一个工作区文件夹');
      return;
    }
    if (state.settings && !state.settings.apiKeySet) {
      openSettings();
      toast('请先在设置中填写 DeepSeek API Key');
      return;
    }
    const text = els.composerInput.value.trim();
    if (!text) return;
    if (!state.chat.sessionId) {
      state.chat.sessionId = 'ui-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    }
    state.chat.lastAssistantText = '';
    state.chat.requestId = null;
    clearWelcomeChat();
    addMessage(els.messages, 'user', text);
    els.composerInput.value = '';
    autoGrow();
    setRunning(true);

    const res = await api.sendChat({
      workspace: state.workspace,
      message: text,
      sessionId: state.chat.sessionId,
    });
    if (!res || !res.ok) {
      addNoticeTo(els.messages, '启动 agent 失败: ' + ((res && res.error) || '未知错误'), 'error');
      setRunning(false);
      return;
    }
    state.chat.requestId = res.requestId;
    updateStatus();
  }

  async function stopRun() {
    if (!state.chat.running || !state.chat.sessionId) return;
    addNoticeTo(els.messages, '正在停止当前任务…');
    try {
      await api.cancelChat(state.chat.sessionId);
    } catch (e) {
      addNoticeTo(els.messages, '停止失败: ' + e.message, 'error');
    }
  }

  // ---------------------------------------------------------------------------------------
  // Agent events
  // ---------------------------------------------------------------------------------------

  function bindAgentEvents() {
    api.onAgentEvent((msg) => {
      if (!state.chat.running) return;
      if (state.chat.requestId && msg.requestId && msg.requestId !== state.chat.requestId) return;
      handleAgentEvent(msg.event || {});
    });
    api.onAgentResult((msg) => {
      if (!state.chat.running) return;
      if (state.chat.requestId && msg.requestId && msg.requestId !== state.chat.requestId) return;
      handleAgentResult(msg);
    });
    api.onAgentStatus((st) => {
      state.server = { ready: Boolean(st.ready), starting: Boolean(st.starting), exitCode: st.exitCode ?? null, error: st.error || null };
      if (st.error) addNoticeTo(els.messages, 'Agent 服务错误: ' + st.error, 'error');
      if (st.exitCode !== undefined && st.exitCode !== null && state.chat.running) {
        addNoticeTo(els.messages, `Agent 进程已退出 (code ${st.exitCode})`, 'error');
        setRunning(false);
      }
      updateStatus();
    });
    api.onAgentError((msg) => {
      addNoticeTo(els.messages, 'Agent 协议错误: ' + (msg && msg.message), 'error');
    });
  }

  function handleAgentEvent(ev) {
    switch (ev.type) {
      case 'usage':
        if (ev.totals) {
          state.stats = ev.totals;
          updateStatus();
        }
        break;
      case 'tool_call':
        addToolCardTo(els.messages, state.chat.pendingTools, ev.name, ev.summary);
        break;
      case 'tool_result':
        updateToolCardIn(state.chat.pendingTools, els.messages, ev);
        break;
      case 'assistant_text':
        if (ev.text && String(ev.text).trim()) {
          addMessage(els.messages, 'assistant', ev.text);
          state.chat.lastAssistantText = String(ev.text).trim();
        }
        break;
      case 'verify_nudge':
        addNoticeTo(els.messages, `验证闸门：文件已修改但未验证，要求模型运行验证命令（第 ${ev.attempt}/2 次）`, 'warn');
        break;
      case 'compaction':
        addNoticeTo(els.messages, `上下文已压缩：摘要 ${ev.summarized} 条旧消息，保留 ${ev.kept} 条`);
        break;
      case 'limit':
        addNoticeTo(els.messages, ev.message || '已达到限制', 'warn');
        break;
      default:
        break;
    }
  }

  function handleAgentResult(msg) {
    const final = String(msg.final || '').trim();
    if (msg.ok) {
      if (final && final !== state.chat.lastAssistantText) {
        addMessage(els.messages, 'assistant', final);
        state.chat.lastAssistantText = final;
      }
    } else {
      if (final && final !== state.chat.lastAssistantText) addMessage(els.messages, 'assistant', final);
      const err = msg.error || '未知错误';
      if (/abort|cancel/i.test(err)) addNoticeTo(els.messages, '已停止当前任务');
      else addNoticeTo(els.messages, '运行失败: ' + err, 'error');
    }
    if (msg.stats) state.stats = msg.stats;
    state.chat.requestId = null;
    setRunning(false);
    updateStatus();
    loadSessions();
  }

  // ---------------------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------------------

  function updateSettingsUI() {
    const s = state.settings || {};
    els.setNote.textContent = `会话目录: ${s.sessionDir || '~/.ego/sessions'} · 配置文件保存在本机应用数据目录，API Key 不会写入会话日志。`;
  }

  function populateProviderSelect() {
    const list = (state.settings && state.settings.providers) || [];
    if (list.length === 0) {
      els.setProvider.innerHTML =
        '<option value="deepseek">DeepSeek</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic Claude</option><option value="openrouter">OpenRouter</option><option value="custom">自定义 / 其他兼容接口</option>';
    } else {
      els.setProvider.innerHTML = list
        .map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`)
        .join('');
    }
  }

  function presetOf(id) {
    const list = (state.settings && state.settings.providers) || [];
    return list.find((p) => p.id === id) || null;
  }

  function updateKeyHint() {
    const s = state.settings || {};
    const id = els.setProvider.value;
    const preset = presetOf(id);
    const envName = preset && preset.keyEnv ? preset.keyEnv : 'EGO_API_KEY';
    if (s.provider && id && id !== s.provider) {
      els.setKeyHint.textContent = `已切换服务商：请填写新服务商的 API Key（留空会清除旧 Key${s.apiKeySet ? `，当前为 ${s.apiKeyMasked}` : ''}）。也可用环境变量 ${envName}。`;
    } else if (s.apiKeySet) {
      els.setKeyHint.textContent = `当前已保存 (${s.apiKeyMasked})，留空则保持不变。也可用环境变量 ${envName}。`;
    } else {
      els.setKeyHint.textContent = `当前未配置 API Key；填写后保存，或设置环境变量 ${envName}。`;
    }
  }

  function onProviderChange() {
    const preset = presetOf(els.setProvider.value);
    if (!preset) return;
    els.setApiFormat.value = preset.apiFormat || 'openai';
    els.setBaseurl.value = preset.baseURL || '';
    els.setModel.value = preset.model || '';
    updateKeyHint();
  }

  function openSettings() {
    const s = state.settings || {};
    els.setProvider.value = s.provider || 'deepseek';
    els.setApiFormat.value = s.apiFormat || 'openai';
    els.setModel.value = s.model || '';
    els.setBaseurl.value = s.baseURL || '';
    els.setApikey.value = '';
    updateKeyHint();
    updateSettingsUI();
    refreshCliStatus();
    els.settingsModal.classList.remove('hidden');
    els.setModel.focus();
  }

  async function refreshCliStatus() {
    if (!api.cliStatus) return;
    try {
      state.cli = await api.cliStatus();
      renderCliStatus();
    } catch (e) {
      els.cliInfo.textContent = '检测失败: ' + e.message;
    }
  }

  function renderCliStatus() {
    const st = state.cli || {};
    if (!st.installed) {
      els.cliInfo.innerHTML = st.available
        ? `状态：<span class="warn">未安装</span><br>将安装到 <code>${esc(st.dest || '')}</code>`
        : '<span class="warn">未找到内置的 CLI 可执行文件</span>';
      els.btnCli.textContent = '安装 ego 命令';
      els.btnCli.disabled = !st.available;
    } else {
      const pathNote = st.inPath ? '<span class="ok">已在用户 PATH 中</span>' : '<span class="warn">尚未加入 PATH</span>';
      els.cliInfo.innerHTML = `状态：<span class="ok">已安装</span>${st.version ? ` v${esc(st.version)}` : ''}<br><code>${esc(st.dest)}</code><br>${pathNote}`;
      els.btnCli.textContent = '卸载 ego 命令';
      els.btnCli.disabled = false;
    }
  }

  async function toggleCli() {
    const st = state.cli || {};
    els.btnCli.disabled = true;
    try {
      const res = st.installed ? await api.cliUninstall() : await api.cliInstall();
      if (!res || !res.ok) {
        toast((res && res.error) || '操作失败');
      } else {
        state.cli = res;
        renderCliStatus();
        if (res.warning) toast(res.warning);
        else if (!st.installed) toast(res.addedToPath ? '已安装 ego 命令，请重新打开终端生效' : '已安装 ego 命令');
        else toast('已卸载 ego 命令');
      }
    } catch (e) {
      toast('操作失败: ' + e.message);
    }
    els.btnCli.disabled = false;
  }

  function closeSettings() {
    els.settingsModal.classList.add('hidden');
  }

  async function saveSettings() {
    const before = state.settings || {};
    const provider = els.setProvider.value;
    const patch = {
      provider,
      apiFormat: els.setApiFormat.value,
      model: els.setModel.value.trim(),
      baseURL: els.setBaseurl.value.trim(),
    };
    const key = els.setApikey.value.trim();
    if (key) patch.apiKey = key;
    else if (before.provider && provider !== before.provider) patch.apiKey = '';
    try {
      state.settings = await api.saveSettings(patch);
      updateSettingsUI();
      updateStatus();
      closeSettings();
      toast('设置已保存，下一次对话生效');
    } catch (e) {
      toast('保存设置失败: ' + e.message);
    }
  }

  // ---------------------------------------------------------------------------------------
  // Status bar
  // ---------------------------------------------------------------------------------------

  function updateStatus() {
    const ws = state.workspace;
    els.stWs.innerHTML = ico('folder') + `<span>${esc(ws || '未打开文件夹')}</span>`;
    els.stWs.title = ws || '点击打开文件夹';
    const s = state.settings || {};
    const providerLabel = s.providerLabel || s.provider || 'DeepSeek';
    els.stModel.textContent = `${providerLabel} · ${s.model || ''}`;
    els.stModel.title = `${s.baseURL || ''} (${s.apiFormat || 'openai'})`;

    const st = state.stats;
    if (st) {
      els.stTokens.textContent = `↑${fmtNum(st.inputTokens)} ↓${fmtNum(st.outputTokens)}`;
      els.stCache.textContent = st.inputTokens > 0 ? `缓存命中 ${(st.cacheHitRate * 100).toFixed(1)}%` : '缓存命中 —';
    } else {
      els.stTokens.textContent = '↑0 ↓0';
      els.stCache.textContent = '缓存命中 —';
    }
    els.stSession.textContent = state.chat.sessionId ? `会话 ${state.chat.sessionId.slice(-6)}` : '新会话';

    const running = state.chat.running;
    const starting = state.server.starting;
    const ready = state.server.ready;
    els.stDot.className = 'dot ' + (running || starting ? 'busy' : ready ? 'ok' : 'idle');
    els.stServer.textContent = running ? 'Agent 运行中…' : starting ? 'Agent 启动中…' : ready ? 'Agent 就绪' : 'Agent 待命';

    els.chatStatus.textContent = state.chat.readOnlyHistory ? '历史会话' : running ? '运行中…' : '待命';
    els.chatStatus.classList.toggle('busy', running);

    const folder = ws ? baseName(ws) : '未打开文件夹';
    els.tbTitle.textContent = `${state.chat.sessionId ? state.chat.sessionId : '新会话'} — ${folder} — ego`;
  }
})();
