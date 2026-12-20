// dev/mock-chrome.js —— 给 dev/panel-mock.html 用的 chrome.* / fetch 模拟层。
// 用来在普通页面（非扩展环境）里端到端验证侧边栏的「切 tab 停止 / 引导点击开新标签页接管」逻辑。
(function () {
  var PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  var M = (window.__mock = {
    tabs: {},
    activeId: 1,
    nextId: 2,
    storage: {
      maskpilot: { apiKey: 'test-key', baseUrl: 'http://mock.local/v1', model: 'mock-model', contextWindow: 1000 },
    },
    listeners: { created: [], activated: [] },
    sent: [],         // 发到页面的消息（{tabId, type}）
    modelCalls: [],   // 模型请求历史
    scenario: null,   // 当前测试场景：{ mode: 'openTab' | 'switchAway' | 'switchOther' }
  });

  M.addTab = function (t) { M.tabs[t.id] = t; return t; };
  M.addTab({ id: 1, windowId: 1, status: 'complete', url: 'https://example.com/a', title: '页A' });
  M.addTab({ id: 3, windowId: 1, status: 'complete', url: 'https://example.com/c', title: '页C' });

  // 模拟「链接/按钮打开了新标签页」：先 onCreated，再激活（onActivated）
  M.openTabFrom = function (fromId, opts) {
    opts = opts || {};
    var id = opts.id || M.nextId++;
    var tab = { id: id, windowId: 1, openerTabId: opts.noOpener ? undefined : fromId, status: 'complete', url: opts.url || 'https://example.com/b', title: opts.title || '页B' };
    M.tabs[id] = tab;
    M.fire('created', tab);
    var delay = opts.activateDelay == null ? 0 : opts.activateDelay;
    function activate() { M.activeId = id; M.fire('activated', { tabId: id, windowId: 1 }); }
    if (delay > 0) setTimeout(activate, delay); else activate();
    return tab;
  };
  M.activate = function (tabId) { M.activeId = tabId; M.fire('activated', { tabId: tabId, windowId: 1 }); };
  M.fire = function (kind, arg) {
    var ls = M.listeners[kind];
    for (var i = 0; i < ls.length; i++) { try { ls[i](arg); } catch (e) { console.error(e); } }
  };

  function guideResult(tabId, last) {
    var tab = M.tabs[tabId] || {};
    var step = Object.assign({
      ok: true, step: 1, selector: '#a', via: 'button', clicked: true, changed: false,
      urlChanged: false, hidden: false, url: tab.url, title: tab.title, ms: 300,
    }, last || {});
    return { ok: true, steps: [step], message: '已执行 1/1 步' };
  }

  M.sendMessage = function (tabId, msg, cb) {
    M.sent.push({ tabId: tabId, type: msg.type });
    setTimeout(function () {
      var tab = M.tabs[tabId] || { title: '', url: '' };
      if (msg.type === 'mp:info') {
        cb({ title: tab.title, url: tab.url, vp: { w: 1200, h: 800, scrollX: 0, scrollY: 0, docH: 2000 }, elements: ['button [button] @10,10 80×30 "按钮"'] });
      } else if (msg.type === 'mp:busy' || msg.type === 'mp:clear') {
        cb({ ok: true });
      } else if (msg.type === 'mp:run') {
        var sc = M.scenario || {};
        if (msg.name !== 'guide') { cb(guideResult(tabId)); return; }
        if (sc.mode === 'openTab') {
          // 新标签页先创建（onCreated），旧页立刻变后台 → guide 以 hidden 返回，
          // onActivated 晚一拍才到（复现「接管登记前 onActivated 到了被当成切走」的竞态）
          var nt = { id: M.nextId++, windowId: 1, openerTabId: tabId, status: 'loading', url: 'about:blank', title: '' };
          M.tabs[nt.id] = nt;
          M.fire('created', nt);
          cb(guideResult(tabId, { clicked: true, hidden: true, via: 'button' }));
          setTimeout(function () {
            nt.status = 'complete'; nt.url = 'https://example.com/b'; nt.title = '页B';
            M.activeId = nt.id;
            M.fire('activated', { tabId: nt.id, windowId: 1 });
          }, sc.activateDelay == null ? 60 : sc.activateDelay);
        } else if (sc.mode === 'openTabEarly') {
          // 常见顺序：新标签页先创建并激活，guide 才以 hidden 返回
          var nt2 = { id: M.nextId++, windowId: 1, openerTabId: tabId, status: 'complete', url: 'https://example.com/b', title: '页B' };
          M.tabs[nt2.id] = nt2;
          M.fire('created', nt2);
          M.activeId = nt2.id;
          M.fire('activated', { tabId: nt2.id, windowId: 1 });
          setTimeout(function () { cb(guideResult(tabId, { clicked: true, hidden: true, via: 'button' })); }, 80);
        } else if (sc.mode === 'hang') {
          // guide 一直等用户操作，不返回（用来测 mp:exit-guide / 用户主动停止）
        } else if (sc.mode === 'blockingSwitch') {
          // 阻塞中的步骤（比如 input 步骤）不会感知 visibilitychange：只能靠 onActivated 发现用户切到了 tab 3
          setTimeout(function () { M.activate(3); }, 50);
          // 不调 cb：模拟步骤还在等
        } else if (sc.mode === 'switchAway') {
          // 用户自己切走了（没点击）：页面变后台，clicked=false
          cb(guideResult(tabId, { clicked: false, hidden: true, via: '' }));
        } else if (sc.mode === 'switchOther') {
          // 用户切到另一个已存在的 tab（没点击，页面变后台）
          cb(guideResult(tabId, { clicked: false, hidden: true, via: '' }));
          setTimeout(function () { M.activate(3); }, 30);
        } else {
          cb(guideResult(tabId));
        }
      } else {
        cb({ ok: true });
      }
    }, 10);
  };

  var runtimeListeners = [];
  window.chrome = {
    runtime: {
      lastError: null,
      onMessage: { addListener: function (f) { runtimeListeners.push(f); } },
      sendMessage: function (msg, cb) {
        if (msg && msg.type === 'mp:capture') return cb({ ok: true, dataUrl: PNG });
        // 模拟 content script 发来的消息（如 mp:exit-guide）：分发给扩展页里注册的 onMessage 监听器，sender.tab 为当前 tab
        runtimeListeners.forEach(function (f) { try { f(msg, { tab: M.tabs[M.activeId] }); } catch (e) { console.error(e); } });
        if (cb) cb({ ok: true });
      },
    },
    storage: {
      local: {
        get: function (keys, cb) {
          var o = {};
          try {
            var saved = JSON.parse(localStorage.getItem('mock-chrome-storage') || '{}');
            Object.keys(saved).forEach(function (k) { M.storage[k] = saved[k]; });
          } catch (e) {}
          (Array.isArray(keys) ? keys : [keys]).forEach(function (k) { if (M.storage[k] !== undefined) o[k] = M.storage[k]; });
          cb(o);
        },
        set: function (o) { Object.assign(M.storage, o); try { localStorage.setItem('mock-chrome-storage', JSON.stringify(M.storage)); } catch (e) {} },
      },
      onChanged: { addListener: function () {} },
    },
    windows: { getCurrent: function (cb) { cb({ id: 1 }); } },
    scripting: { executeScript: function () { return Promise.reject(new Error('mock: no content script')); } },
    tabs: {
      onCreated: { addListener: function (f) { M.listeners.created.push(f); } },
      onActivated: { addListener: function (f) { M.listeners.activated.push(f); } },
      query: function (q, cb) { cb([M.tabs[M.activeId]].filter(Boolean)); },
      get: function (id, cb) { cb(M.tabs[id] || null); },
      sendMessage: function (id, msg, cb) { M.sendMessage(id, msg, cb); },
    },
  };

  // ── 模型：第 1 次回一个 guide 工具调用；工具结果回来后回最终文本 ──
  // scenario.mode === 'dsml'：模型把工具调用写成 DeepSeek DSML 文本（分段流式吐出来）
  window.fetch = function (url, opts) {
    var body = JSON.parse(opts.body);
    M.modelCalls.push(body.messages);
    var hasAssistant = body.messages.some(function (m) { return m.role === 'assistant'; });
    var lines = [];
    if (M.scenario && (M.scenario.mode === 'dsml' || M.scenario.mode === 'dsml2')) {
      if (!hasAssistant) {
        var P = M.scenario.mode === 'dsml2' ? '< | | DSML | | ' : '<｜DSML｜';
        var Q = M.scenario.mode === 'dsml2' ? '</ | | DSML | | ' : '</｜DSML｜';
        var dsml = M.scenario.mode === 'dsml2'
          ? '我要高亮一下。\n' + P + 'calls>\n' + P + 'invoke name="highlight">\n' + P + 'parameter name="selector" string="true">#a' + Q + 'parameter>\n' + Q + 'invoke>\n' + Q + 'calls>'
          : '我要点一下这个按钮。\n<｜DSML｜calls>\n<｜DSML｜invoke name="guide">\n<｜DSML｜parameter name="steps" string="false">' +
            JSON.stringify([{ selector: '#a', text: '点这里', button: '按钮' }]) +
            '</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜calls>';
        for (var i = 0; i < dsml.length; i += 40) {
          lines.push('data: ' + JSON.stringify({ choices: [{ delta: { content: dsml.slice(i, i + 40) } }] }));
        }
        lines.push('data: ' + JSON.stringify({ choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      } else {
        lines.push('data: ' + JSON.stringify({ choices: [{ delta: { content: '好了' } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }));
      }
      lines.push('data: [DONE]');
      return Promise.resolve(new Response(lines.join('\n\n') + '\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }
    var hasAssistant2 = hasAssistant;
    var sse;
    if (!hasAssistant2) {
      var tc = { index: 0, id: 'call_1', type: 'function', function: { name: 'guide', arguments: JSON.stringify({ steps: [{ selector: '#a', text: '点这里', button: '按钮' }] }) } };
      sse = 'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [tc] } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }) + '\n\ndata: [DONE]\n\n';
    } else {
      sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '好了' } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }) + '\n\ndata: [DONE]\n\n';
    }
    return Promise.resolve(new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  };
})();
