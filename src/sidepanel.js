// 侧边栏（Chrome 原生 Side Panel）：对话 UI + agent 循环。
// 模型请求在这里直接流式发出（扩展页有 host_permissions，不受页面 CORS 限制）；
// 工具在 content script 里执行（选择器定位、坐标实时测量），截图由 background 抓。
(function () {
  var DEFAULTS = { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', contextWindow: 128000 };
  var SESSION_KEY = 'ezbrowser.session'; // 共享会话：所有 tab 共用一个会话框（侧边栏文档按窗口共享）
  var INSTANCE_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var MAX_STEPS = 128;
  var SHOT_MAX_W = 1280;
  var MAX_HISTORY = 16;

  var settings = Object.assign({}, DEFAULTS);
  var history = []; // 共享会话历史：{ role: 'user' | 'assistant', content }
  var busy = false;
  var turnId = 0;
  var currentAbort = null;
  var lastShot = null;
  var emptyHTML = '';
  var myWindowId = null;
  var runTabId = null; // 当前正在驱动的 tab（Agent 操作的是「当前激活的 tab」；点击开新标签页时会被接管）
  var recentTabs = []; // 最近创建的 tab：用来识别「点击打开了新标签页」
  var guideWatch = null; // 正在等用户点击的 guide 调用：{ tabId, since, until }（判断新激活的 tab 是不是它点开的）
  var pendingUserText = null; // 本轮用户消息原文：runTurn 正常结束时才入 history；被打断时由 stopTurn 补入
  var activeTool = null; // 正在执行（转圈）的工具行：停止时把它标成已停止，别让「执行中…」一直挂着

  var msgsBox = document.getElementById('msgs');
  var input = document.getElementById('input');
  var sendBtn = document.getElementById('send');
  var pillModel = document.getElementById('pill-model');
  var modelName = document.getElementById('model-name');
  var pillCtx = document.getElementById('pill-ctx');
  var ctxRing = document.getElementById('ctx-ring');
  var ctxText = document.getElementById('ctx-text');
  var contextUsage = null; // 最近一次模型响应的 usage：{ prompt, completion, total }
  var settingsBox = document.getElementById('settings');

  var TOOL_LABEL = {
    guide: 'guide', ui_click: 'ui_click', list_elements: 'list_elements', read_text: 'read_text', highlight: 'highlight', arrow: 'arrow', label: 'label',
    zoom: 'zoom', scroll_to: 'scroll_to', clear_marks: 'clear_marks', undo_mark: 'undo_mark', take_screenshot: 'take_screenshot',
  };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function scrollToEnd() { msgsBox.scrollTop = msgsBox.scrollHeight; }
  function clip(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; }

  function mdToHtml(text) {
    var s = String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    s = s.replace(/```[^\n]*\n?([\s\S]*?)```/g, function (m, c) { return '<pre><code>' + c.replace(/\n$/, '') + '</code></pre>'; });
    s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/^#{2,3}\s?(.+)$/gm, '<strong>$1</strong>');
    // 简易无序列表：连续的 "- xxx" 行
    s = s.replace(/(^|\n)((?:[-*] .+(?:\n|$))+)/g, function (m, pre, block) {
      var items = block.trim().split('\n').map(function (l) { return '<li>' + l.replace(/^[-*] /, '') + '</li>'; }).join('');
      return pre + '<ul>' + items + '</ul>';
    });
    s = s.replace(/\n/g, '<br>');
    s = s.replace(/<\/ul><br>/g, '</ul>');
    return s;
  }

  function addNote(text) {
    var old = msgsBox.querySelector('.note');
    if (old) old.remove();
    var n = el('div', 'note', text);
    msgsBox.appendChild(n);
    scrollToEnd();
  }

  function addUser(text) {
    var empty = document.getElementById('empty');
    if (empty) empty.remove();
    var b = el('div', 'msg user', text);
    msgsBox.appendChild(b);
    scrollToEnd();
    return b;
  }

  // <end_reason> 块（user 角色）：用户主动停止 / 切换标签页导致上一轮被打断
  function isEndReason(m) {
    return m && m.role === 'user' && /^<end_reason>[\s\S]*<\/end_reason>\s*$/.test(String(m.content || ''));
  }
  function addUserEndReason(text) {
    // 历史里存的是给模型看的原始 <end_reason> 块；UI 展示成一条分隔线式的停止提示
    var src = String(text || '');
    var reason = (src.match(/停止原因[:：]\s*(.+)/) || [])[1] || '已停止';
    var when = (src.match(/停止时间[:：]\s*(.+)/) || [])[1] || '';
    var d = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2}:\d{2})$/.exec(when);
    var shown = d ? ((d[1] === String(new Date().getFullYear()) ? '' : d[1] + '-') + d[2] + '-' + d[3] + ' ' + d[4]) : when;
    var empty = document.getElementById('empty');
    if (empty) empty.remove();
    var b = el('div', 'msg user end-reason');
    var inner = el('span', 'er-txt');
    inner.appendChild(el('span', 'er-reason', '已停止' + (reason ? ' · ' + reason.trim() : '')));
    if (shown) inner.appendChild(el('span', 'er-time', shown.trim()));
    b.appendChild(inner);
    msgsBox.appendChild(b);
    scrollToEnd();
    return b;
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function endReasonText(reason) {
    var d = new Date();
    var t = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    return '<end_reason>\n停止原因: ' + reason + '\n停止时间: ' + t + '\n</end_reason>';
  }

  function addTurn() {
    var t = el('div', 'step');
    msgsBox.appendChild(t);
    scrollToEnd();
    return t;
  }

  // ── 流式渲染 ──

  // 一次模型回复的流式视图：reasoning → details.think，content → md，tool_calls 之后另起工具组
  function createStreamView(turn) {
    var think = null, thinkBody = null, md = null;
    var pending = false;
    var state = { content: '', reasoning: '' };

    function ensureThink() {
      if (think) return;
      think = el('details', 'think');
      var sum = el('summary', null, '思考中…');
      thinkBody = el('div', 'think-body');
      think.appendChild(sum); think.appendChild(thinkBody);
      turn.appendChild(think);
    }
    function ensureMd() {
      if (md) return;
      md = el('div', 'md md-live');
      turn.appendChild(md);
    }
    function render() {
      pending = false;
      if (state.reasoning) {
        ensureThink();
        thinkBody.textContent = state.reasoning;
        thinkBody.scrollTop = thinkBody.scrollHeight;
      }
      if (state.content) {
        ensureMd();
        md.innerHTML = mdToHtml(stripDsmlPreview(state.content));
      }
      scrollToEnd();
    }
    function schedule() {
      if (pending) return;
      pending = true;
      requestAnimationFrame(render);
    }
    return {
      update: function (acc) {
        if (acc.reasoning) { state.reasoning = acc.reasoning; }
        if (acc.content) { state.content = acc.content; }
        schedule();
      },
      finish: function () {
        if (pending) { pending = false; render(); }
        if (think) {
          var sum = think.querySelector('summary');
          sum.textContent = '思考 · ' + state.reasoning.length + ' 字';
        }
        if (md) md.classList.remove('md-live');
      },
      drop: function () {
        // 重试（去掉图片）前清掉这一轮已渲染的半成品
        if (think) { think.remove(); think = null; }
        if (md) { md.remove(); md = null; }
        state.content = ''; state.reasoning = '';
      },
    };
  }

  // ── 工具块 / 工具组 ──

  function argsSummary(name, a) {
    if (!a || !Object.keys(a).length) return '';
    if (name === 'guide') {
      var st = a.steps || (a.selector ? [a] : []);
      return st.length + ' 步：' + st.map(function (s) { return clip((s && (s.text || s.button)) || (s && s.selector) || '?', 10); }).join(' → ');
    }
    if (name === 'arrow') return (a.from || '?') + ' → ' + (a.to || '?');
    if (name === 'label') return (a.selector || '?') + ' 「' + clip(a.text, 14) + '」';
    if (name === 'highlight' || name === 'zoom' || name === 'scroll_to' || name === 'read_text' || name === 'ui_click') return a.selector || '';
    if (name === 'list_elements') return a.filter ? 'filter=' + a.filter : '';
    return JSON.stringify(a);
  }

  function createGroup(turn) {
    var g = el('div', 'tgroup');
    var bar = el('button', 'gbar');
    bar.innerHTML = '<span class="spinner"></span><span class="dot" style="display:none"></span><span class="cnt"></span><span class="names"></span><span class="active"></span>';
    var body = el('div', 'gbody');
    g.appendChild(bar); g.appendChild(body);
    bar.addEventListener('click', function () { g.classList.toggle('closed'); });
    g._tools = [];
    g._body = body;
    g._bar = bar;
    turn.appendChild(g);
    scrollToEnd();
    return g;
  }

  function refreshGroup(g) {
    var names = {}, order = [], running = null, done = 0;
    for (var i = 0; i < g._tools.length; i++) {
      var t = g._tools[i];
      var n = t.name;
      if (!names[n]) { names[n] = 0; order.push(n); }
      names[n]++;
      if (t.state === 'running') running = n; else done++;
    }
    var list = order.map(function (n) { return names[n] > 1 ? n + ' ×' + names[n] : n; }).join('、');
    g._bar.querySelector('.cnt').textContent = g._tools.length + ' 个工具调用';
    g._bar.querySelector('.names').textContent = list;
    g._bar.querySelector('.active').textContent = running ? '⚙ ' + running + ' 执行中…' : '';
    g._bar.querySelector('.spinner').style.display = running ? '' : 'none';
    g._bar.querySelector('.dot').style.display = running ? 'none' : '';
  }

  function addTool(g, name, args) {
    var t = el('div', 'tool');
    t.name = name; t.state = 'running';
    activeTool = t;
    var head = el('button', 'thead');
    head.innerHTML = '<span class="arrow">▸</span><span class="spinner"></span><span class="tname"></span><span class="targs"></span><span class="preview"></span>';
    head.querySelector('.tname').textContent = name;
    head.querySelector('.targs').textContent = clip(argsSummary(name, args), 40);
    var detail = el('div', 'detail');
    var argsSec = el('div');
    argsSec.innerHTML = '<span class="label">args</span>';
    var argsPre = el('pre', null, JSON.stringify(args || {}, null, 2));
    argsSec.appendChild(argsPre);
    var resSec = el('div');
    resSec.innerHTML = '<span class="label">result</span>';
    var resPre = el('pre', null, '…');
    resSec.appendChild(resPre);
    detail.appendChild(argsSec); detail.appendChild(resSec);
    t.appendChild(head); t.appendChild(detail);

    head.addEventListener('click', function () {
      t.classList.toggle('open');
      head.querySelector('.arrow').textContent = t.classList.contains('open') ? '▾' : '▸';
    });
    g._body.appendChild(t);
    g._tools.push(t);
    refreshGroup(g);
    scrollToEnd();
    return t;
  }

  function finishTool(t, result) {
    if (activeTool === t) activeTool = null;
    var ok = !!(result && result.ok);
    t.state = ok ? 'done' : 'error';
    var head = t.querySelector('.thead');
    head.querySelector('.spinner').style.display = 'none';
    var dot = el('span', ok ? 'dot' : 'err-tag', ok ? '' : 'error');
    head.insertBefore(dot, head.querySelector('.tname'));
    head.querySelector('.preview').textContent = clip((result && result.message) || '', 60);
    t.querySelectorAll('.detail pre')[1].textContent = JSON.stringify(result, null, 2);
    var g = t.parentElement && t.parentElement.parentElement;
    if (g && g._tools) refreshGroup(g);
  }

  function parseArgs(raw) {
    if (raw && typeof raw === 'object') return raw;
    try { return JSON.parse(raw || '{}') || {}; } catch (e) { return {}; }
  }

  // ── 通信 ──

  function activeTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        resolve(tabs && tabs[0] ? tabs[0] : null);
      });
    });
  }

  var CONTENT_FILES = ['src/shared/tools-schema.js', 'src/content/dom.js', 'src/content/mask.js', 'src/content/overlay.js', 'src/content/tools.js', 'src/content/main.js'];

  function injectContent(tabId) {
    return chrome.scripting.executeScript({ target: { tabId: tabId }, files: CONTENT_FILES });
  }

  function sendTab(tabId, msg) {
    return new Promise(function (resolve, reject) {
      chrome.tabs.sendMessage(tabId, msg, function (r) {
        if (!chrome.runtime.lastError) {
          if (r === undefined) return reject(new Error('页面没有响应'));
          return resolve(r);
        }
        // 页面在装扩展/重载之前就开着了：没有 content script，现场注入后重试
        injectContent(tabId).then(function () {
          chrome.tabs.sendMessage(tabId, msg, function (r2) {
            if (chrome.runtime.lastError) return reject(new Error('无法在此页面运行：' + chrome.runtime.lastError.message));
            if (r2 === undefined) return reject(new Error('页面没有响应'));
            resolve(r2);
          });
        }, function (e) {
          reject(new Error('无法在此页面运行：' + ((e && e.message) || e)));
        });
      });
    });
  }

  function sendBg(msg) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage(msg, function (r) {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(r);
      });
    });
  }

  // 给模型看的截图：缩到 ≤1280 宽 jpeg
  async function capturePage() {
    var r = await sendBg({ type: 'mp:capture' });
    if (!r || !r.ok) throw new Error((r && r.error) || '截图失败');
    var img = await new Promise(function (resolve, reject) {
      var i = new Image();
      i.onload = function () { resolve(i); };
      i.onerror = function () { reject(new Error('截图解码失败')); };
      i.src = r.dataUrl;
    });
    var scale = Math.min(1, SHOT_MAX_W / img.naturalWidth);
    var w = Math.max(1, Math.round(img.naturalWidth * scale));
    var h = Math.max(1, Math.round(img.naturalHeight * scale));
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return { url: c.toDataURL('image/jpeg', 0.72), w: w, h: h };
  }

  // ── 模型请求（流式） ──

  function modelUrl() {
    var base = String(settings.baseUrl || DEFAULTS.baseUrl).replace(/\/+$/, '');
    return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  }

  function hasImages(messages) {
    return messages.some(function (m) {
      return Array.isArray(m.content) && m.content.some(function (p) { return p && p.type === 'image_url'; });
    });
  }

  function stripImages(messages) {
    return messages.map(function (m) {
      if (!Array.isArray(m.content)) return m;
      var text = m.content.filter(function (p) { return p && p.type !== 'image_url'; }).map(function (p) { return p.text || ''; }).join('\n');
      return Object.assign({}, m, { content: text || '[图片已省略]' });
    });
  }

  /* ── DeepSeek DSML 文本工具调用 ──
     DeepSeek 新模型（deepseek-v3.2 系）有时不把工具调用放在 tool_calls 字段，而是直接写进 content：
       <｜DSML｜calls><｜DSML｜invoke name="guide"><｜DSML｜parameter name="steps" string="false">…</…></｜DSML｜invoke></…>
     这里把它从 content 里抽出来转成普通 tool_calls（界面不再显示原始 DSML，也不会因此卡住）。 */
  var DSML_P = '<\\s*[|｜]\\s*[|｜]?\\s*DSML\\s*[|｜]\\s*[|｜]?\\s*';
  var DSML_CLOSE = '<\\/\\s*[|｜]\\s*[|｜]?\\s*DSML\\s*[|｜]\\s*[|｜]?\\s*';
  var DSML_CALLS_RE = new RegExp(DSML_P + '(?:function_)?calls\\s*>([\\s\\S]*?)' + DSML_CLOSE + '(?:function_)?calls\\s*>', 'g');
  var DSML_INVOKE_RE = new RegExp(DSML_P + 'invoke\\s+name\\s*=\\s*["\']([^"\']+)["\']\\s*>([\\s\\S]*?)' + DSML_CLOSE + 'invoke\\s*>', 'g');
  var DSML_PARAM_RE = new RegExp(DSML_P + 'parameter\\s+([^>]*)>([\\s\\S]*?)' + DSML_CLOSE + 'parameter\\s*>', 'g');

  function parseDsmlInvokes(body, out) {
    var m;
    DSML_INVOKE_RE.lastIndex = 0;
    while ((m = DSML_INVOKE_RE.exec(body))) {
      var name = m[1];
      var args = {};
      var pm;
      DSML_PARAM_RE.lastIndex = 0;
      while ((pm = DSML_PARAM_RE.exec(m[2]))) {
        var attrs = pm[1] || '';
        var nm = /name\s*=\s*"([^"]+)"/.exec(attrs) || /name\s*=\s*'([^']+)'/.exec(attrs);
        if (!nm) continue;
        var isStr = /string\s*=\s*"true"/.test(attrs) || /string\s*=\s*'true'/.test(attrs);
        var raw = pm[2];
        var val = raw;
        if (!isStr) { try { val = JSON.parse(raw); } catch (e) { val = raw; } }
        args[nm[1]] = val;
      }
      out.push({ name: name, arguments: JSON.stringify(args) });
    }
  }

  // 从 content 里抽出 DSML 工具调用；返回 { content: 去掉 DSML 后的文本, calls: [{name, arguments}] }
  function extractDsml(text) {
    var s = String(text == null ? '' : text);
    var calls = [];
    if (!/DSML/i.test(s)) return { content: s, calls: calls };
    var m;
    var hadBlock = false;
    DSML_CALLS_RE.lastIndex = 0;
    var rest = s.replace(DSML_CALLS_RE, function (all, body) { hadBlock = true; parseDsmlInvokes(body, calls); return ''; });
    // 没有 calls 包裹、只有裸 invoke 的情况
    if (!hadBlock && !calls.length) {
      parseDsmlInvokes(rest, calls);
      if (calls.length) rest = rest.replace(DSML_INVOKE_RE, '');
    }
    return { content: rest.replace(/\n{3,}/g, '\n\n').trim(), calls: calls };
  }

  // 流式展示用：截图时把未完成的 DSML 尾巴也除掉（不让原始标记在界面上一闪一闪）
  function stripDsmlPreview(text) {
    var s = String(text == null ? '' : text);
    if (!/DSML/.test(s)) return s;
    var out = s.replace(DSML_CALLS_RE, '').replace(DSML_INVOKE_RE, '');
    var idx = out.search(/<\s*[|｜]\s*[|｜]?\s*DSML/);
    if (idx >= 0) out = out.slice(0, idx);
    return out;
  }

  function applyDelta(acc, d) {
    if (d.usage) {
      var u = d.usage;
      acc.usage = { prompt: u.prompt_tokens || 0, completion: u.completion_tokens || 0, total: u.total_tokens || 0 };
    }
    var ch = d.choices && d.choices[0];
    if (!ch || !ch.delta) return;
    var delta = ch.delta;
    if (delta.content) acc.content += delta.content;
    if (delta.reasoning_content) acc.reasoning += delta.reasoning_content;
    if (delta.tool_calls) {
      for (var i = 0; i < delta.tool_calls.length; i++) {
        var tc = delta.tool_calls[i];
        var slot = acc.toolCalls[tc.index];
        if (!slot) slot = acc.toolCalls[tc.index] = { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) slot.id = tc.id;
        if (tc.function) {
          if (tc.function.name) slot.function.name += tc.function.name;
          if (tc.function.arguments) slot.function.arguments += tc.function.arguments;
        }
      }
    }
  }

  // 发一次流式请求，返回 {content, reasoning, toolCalls}
  async function streamOnce(payload, onUpdate, signal) {
    var res = await fetch(modelUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.apiKey },
      body: JSON.stringify(Object.assign({ model: settings.model || DEFAULTS.model, temperature: 0.2, stream: true, stream_options: { include_usage: true } }, payload)),
      signal: signal,
    });
    if (!res.ok) {
      var text = await res.text();
      var msgText = 'HTTP ' + res.status + '：' + String(text || '').slice(0, 300);
      try { var j = JSON.parse(text); if (j.error) msgText = j.error.message || JSON.stringify(j.error); } catch (e) {}
      var err = new Error(msgText);
      err.status = res.status;
      throw err;
    }
    var acc = { content: '', reasoning: '', toolCalls: [], usage: null };
    var reader = res.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    while (true) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      var idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        var line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line || line.indexOf('data:') !== 0) continue;
        var data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try { applyDelta(acc, JSON.parse(data)); } catch (e) {}
        if (onUpdate) onUpdate(acc);
      }
    }
    var tcs = acc.toolCalls.filter(Boolean);
    // DSML 文本工具调用：从 content 里抽出来，转成普通 tool_calls
    var dx = extractDsml(acc.content);
    if (dx.calls.length) {
      acc.content = dx.content;
      for (var d = 0; d < dx.calls.length; d++) tcs.push({ id: 'dsml_' + tcs.length, type: 'function', function: dx.calls[d] });
    }
    for (var t = 0; t < tcs.length; t++) if (!tcs[t].id) tcs[t].id = 'call_' + t;
    return { content: acc.content, reasoning: acc.reasoning, toolCalls: tcs, usage: acc.usage || null };
  }

  // 带图片回退的流式请求：模型不接受图片（400/422）→ 去图重试一次
  async function callModel(payload, view, signal) {
    var notice = '';
    try {
      var msg = await streamOnce(payload, function (acc) { view.update(acc); }, signal);
      return { message: msg, notice: notice };
    } catch (e) {
      if (!e.status || (e.status !== 400 && e.status !== 422) || !hasImages(payload.messages)) throw e;
      view.drop();
      notice = '当前模型不接受图片输入，已去掉截图重试（如需看截图请换支持视觉的模型）';
      var msg2 = await streamOnce(Object.assign({}, payload, { messages: stripImages(payload.messages) }), function (acc) { view.update(acc); }, signal);
      return { message: msg2, notice: notice };
    }
  }

  function buildSystem(info) {
    return [
      '你是 ezbrowser，一个常驻在浏览器右侧边栏的「页面引导 Agent」。你能读当前页面，可以在网页上画蒙版/高亮/箭头/文字，并带着用户一步步完成操作。',
      '',
      '工作方式（重要）：',
      '1. 每次用户发言前，系统会先插入一条 <agent_status> 消息，告诉你当前所在的页面（标题、URL、视口、可交互元素清单）。直接用里面的 CSS 选择器，不要反复调用 list_elements。',
      '2. 主力工具是 guide：一次传入你规划好的一条步骤线（steps 数组，1~6 步）。执行器会逐步演出：整页压暗 + 目标元素聚光开洞 + 文字标签 + 可选的一个按钮，不用你再逐次请求。',
      '   - input 步骤（input:true）：目标元素是输入框/文本域，聚光照亮并自动聚焦它，执行器阻塞等用户填完、点蒙版按钮确认（默认「填好了，继续」，可用 button 自定义文案），结果带上用户填的值 value / filled，然后才进下一步。**需要用户输入内容的步骤（填写标题/表单/搜索词）必须用 input:true**，不能用无按钮步骤（它会自动往下走，用户来不及填）。',
      '   - manual 步骤（manual:true）：用户自己操作目标元素（上传文件/选文件/拖拽/验证码等），蒙版不代点。聚光照亮目标，用户做完后点蒙版按钮确认（默认「我已完成，继续」，可用 button 自定义），结果 manual:true、changed。目标是 file input 或包着 file input 的 label 时自动按 manual 处理。**上传/选文件的步骤务必用 manual:true，不要用共享点击（代点上上传按钮会弹出系统文件选择框，脚本拿不到结果、页面也不会有变化）。目标要选页面上看得见的「上传」按钮/上传区域（不要选隐藏的 input[type=file]：它往往 opacity:0，列不出来也圈不出来）。',
      '   - 带 button 的步骤：页面上出现按钮，点它 = 点目标元素本身（共享点击）。执行器会等用户点了，点击后自动观察页面变化（DOM 变动 / URL 跳转），把结果（第几步、用户是否点了、页面有无变化、新 URL）回传给你，再执行你规划的下一个步骤。',
      '   - 不带 button、也不是 input/manual 的步骤：画完立刻返回、留屏幕上不阻塞——你接着画下一步或继续思考（步骤线中间的无按钮步骤按文字长度停留一段阅读时间后自动进下一步，可用 step.dwell 指定毫秒数；最后一步无按钮则留在屏幕上）。',
      '   - 蒙版右上角有「退出引导」按钮：用户点它 = 停止本轮对话（会在对话记录里插入一条 <end_reason>，停止原因「用户退出引导」）。',
      '   - 蒙版的生命周期 = 你本次 run：run 结束（最终回答 / 用户停止 / 切 tab）时整层蒙版和标注统一清掉。所以想给用户留一个收尾状态时，收尾步骤用带按钮的（如「知道了」）。',
      '   - 先规划再执行：一次尽量把整条路径给出（1~4 步）。注意点击可能让页面跳转或重绘，后面步骤的选择器可能失效：不确定的地方少规划，等结果回来再重新规划。',
      '   - 每步最多一个按钮。某一步失败（找不到元素）或被打断，执行器会中断这条步骤线并把已执行的结果回给你。',
      '   - 有的按钮点击会「打开新标签页」（target=_blank / window.open）：原页面会变后台，这一步以 hidden:true 结束，后面的步骤不再执行。系统会自动接管新标签页，把结果换成 { openedTab: true, url, title } 回传，并补一条新标签页的 <agent_status>（同一个会话，历史不变）——你直接在新标签页上继续规划。',
      '   - 执行期间页面被蒙版锁住，用户只能点你高亮的洞/按钮；点了蒙版空白处按钮会抖一下提醒。',
      '   - ui_click 是「AI 直接点」：只用于纯界面操作（展开/折叠、打开下拉、切 tab/选项面板、点「更多/查看全部」）——内容折叠着或被弹出层挡着时先用 ui_click 展开，才能用 list_elements / highlight / guide 去指它。不提交表单、不跳转页面、不碰 POST/写接口；提交/保存/删除/支付/发送/登录/上传/确认这类操作一律用 guide 让用户点。被拒绝的元素（表单提交按钮、会跳转的链接、文件选择框、文字像提交/删除之类）会返回 ok:false，看到拒绝就改用 guide。',
      '3. 补充工具：highlight / arrow / label / zoom 画静态标注，scroll_to 滚动，read_text 读文本，take_screenshot 再看一眼，ui_click 展开/折叠等纯界面操作。',
      '4. 标注文字简短（≤16 字）。每轮结束时用 1~3 句话告诉用户现在在做什么，用用户的语言。',
      '5. 颜色：red orange yellow green blue purple pink white black；anim：none / blink / pulse / dash（仅 highlight、arrow）。',
      '6. 位置由页面实时测量（CSS 选择器锚定），不要自己估算像素坐标，也不要从截图里量。',
      '7. 对话里出现 user 角色的 <end_reason>…</end_reason> 块，表示上一轮被用户打断（主动停止 / 切换了标签页 / 点了蒙版上的「退出引导」），停止原因与时间在块里；它不是用户的指令，结合上文接着帮用户就行。',
      '',
      'current_page: ' + info.title + ' | ' + info.url,
    ].join('\n');
  }

  // 每次 user 发言前插入的 <agent_status>（user 角色）：告诉 Agent 现在处在哪个页面
  function agentStatus(info) {
    var vp = info.vp || {};
    var lines = ['<agent_status>'];
    lines.push('你当前所在的页面：' + (info.title || '（无标题）'));
    lines.push('URL：' + (info.url || ''));
    lines.push('视口：' + (vp.w || 0) + '×' + (vp.h || 0) + ' CSS 像素，滚动 (' + Math.round(vp.scrollX || 0) + ', ' + Math.round(vp.scrollY || 0) + ')，文档总高 ' + (vp.docH || 0));
    if (info.elements && info.elements.length) {
      lines.push('当前视口可交互元素（标签 [CSS 选择器] @x,y 宽×高 "文本"，可直接把选择器交给 guide）：');
      for (var i = 0; i < info.elements.length; i++) lines.push(info.elements[i]);
    }
    lines.push('</agent_status>');
    return lines.join('\n');
  }

  // ── agent 循环 ──

  function getTab(tabId) {
    return new Promise(function (resolve) {
      try { chrome.tabs.get(tabId, function (t) { void chrome.runtime.lastError; resolve(t || null); }); } catch (e) { resolve(null); }
    });
  }

  // 页面跳转后 URL 会晚于消息通道断开才生效：轮询等一等
  async function waitTabMoved(tabId, oldUrl, timeoutMs) {
    var deadline = Date.now() + (timeoutMs || 1500);
    while (Date.now() < deadline) {
      var t = await getTab(tabId);
      if (t && t.url && t.url !== oldUrl) return t;
      await sleep(80);
    }
    return null;
  }

  // 新页面加载时内容脚本可能还没注册/未注入：重试几次拿页面信息
  async function pullInfo(tabId) {
    for (var k = 0; k < 12; k++) {
      try { return await sendTab(tabId, { type: 'mp:info' }); } catch (e) { await sleep(150); }
    }
    return null;
  }

  // 等 tab 加载完成（新页面 / 新标签页还在加载时）
  async function waitTabComplete(tabId, timeoutMs) {
    var dl = Date.now() + (timeoutMs || 5000);
    var t = null;
    while (Date.now() < dl) {
      t = await getTab(tabId);
      if (t && t.status === 'complete' && t.url && !/^about:blank/.test(t.url)) return t;
      await sleep(120);
    }
    return t;
  }

  /* 新标签页是引导点击打开的？须是这次 guide 调用开始之后创建的，且 opener 是本 tab
     （个别 window.open 不带 openerTabId：同窗口、无 opener 的也算）。 */
  function isGuideOpened(x, fromTabId, sinceTs) {
    if (!x || x.id === fromTabId) return false;
    if (x.ts < (sinceTs || 0) - 100) return false;
    if (x.openerTabId === fromTabId) return true;
    return x.openerTabId == null && myWindowId != null && x.windowId === myWindowId;
  }

  /* 点击后是否开了新标签页：在 sinceTs 之后创建的 tab。取到就消费掉（从 recentTabs 移除），每次点击只接管一次。 */
  function takeOpenedTab(fromTabId, sinceTs) {
    var hit = null;
    var rest = [];
    for (var i = 0; i < recentTabs.length; i++) {
      var x = recentTabs[i];
      if (isGuideOpened(x, fromTabId, sinceTs)) { if (!hit || x.ts > hit.ts) hit = x; } else rest.push(x);
    }
    if (hit) recentTabs = rest;
    return hit;
  }

  /* onActivated 时用：新激活的 tab 是不是当前这条 guide 正在等用户点击时打开的？ */
  function isGuideOpenedTab(tabId) {
    if (!guideWatch || Date.now() > guideWatch.until) return false;
    return recentTabs.some(function (x) { return x.id === tabId && isGuideOpened(x, guideWatch.tabId, guideWatch.since); });
  }

  async function runTurn(text, turn, tabId, myTurn, signal) {
    var info;
    try { info = await sendTab(tabId, { type: 'mp:info' }); }
    catch (e) { throw new Error('无法访问当前页面：' + e.message); }

    var msgs = [{ role: 'system', content: buildSystem(info) }].concat(history);
    // 新对话：清掉上一次留下的蒙版与标注（画完不常驻）
    try { await sendTab(tabId, { type: 'mp:clear' }); } catch (e) {}
    // 每次 user 发言前先插一条 <agent_status>（user 角色）：把当前页面交底给 Agent
    msgs.push({ role: 'user', content: agentStatus(info) });

    function busyTab(on, label) {
      return sendTab(tabId, { type: 'mp:busy', on: on, text: label }).catch(function () {});
    }

    // 不再在发消息时附带页面截图（需要看页面时由 Agent 调 take_screenshot）
    msgs.push({ role: 'user', content: text });

    var finalText = '';
    var done = false;
    runTabId = tabId;
    pendingUserText = text;

    try {
      for (var step = 0; step < MAX_STEPS; step++) {
        if (myTurn !== turnId) return;
        // 思考期间给页面套一层遮罩（禁止点击），别让页面在等的时候被点乱
        await busyTab(true, 'AI 正在思考…');
        if (myTurn !== turnId) return;
        var view = createStreamView(turn);
        var r = await callModel({ messages: msgs, tools: window.MP.toolSchemas }, view, signal);
        view.finish();
        // 每次模型响应回来先把上下文用量刷进左下角的圆环（prompt+completion 就是当前上下文占用）
        if (r.message && r.message.usage) setContextUsage(r.message.usage);
        if (myTurn !== turnId) return;
        if (r.notice) addNote(r.notice);
        var msg = r.message;
        var tcs = msg.toolCalls || [];

        if (!tcs.length) {
          finalText = msg.content || '';
          done = true;
          break;
        }

        await busyTab(false);
        msgs.push({ role: 'assistant', content: msg.content || '', tool_calls: tcs });

        // 每步的工具归本步新建的组：思考/正文按时间顺序排在它们前面
        var g = createGroup(turn);

        var needShot = false;
        var stopped = false;
        var navigated = false;
        for (var i = 0; i < tcs.length; i++) {
          if (myTurn !== turnId) return;
          var tc = tcs[i];
          var name = tc.function && tc.function.name;
          var args = parseArgs(tc.function && tc.function.arguments);
          var toolEl = addTool(g, TOOL_LABEL[name] || name || 'tool', args);
          var toolStartedAt = Date.now();
          if (name === 'guide') guideWatch = { tabId: tabId, since: toolStartedAt, until: Date.now() + 4000 };
          var result;
          try { result = await sendTab(tabId, { type: 'mp:run', name: name, args: args }); }
          catch (e) {
            // 引导里的点击可能让页面整页跳转，消息通道断了——那就是「页面跳走了」
            var moved = await waitTabMoved(tabId, info.url, 1500);
            if (moved) {
              navigated = true;
              result = { ok: true, navigated: true, url: moved.url, title: moved.title, message: '页面已跳转到：' + moved.url + '（这条步骤线被跳转打断，后续步骤未执行）' };
            } else {
              result = { ok: false, message: e.message };
            }
          }
          if (myTurn !== turnId) return;

          /* 用户点了蒙版上的「退出引导」/ 页面变后台但这一步根本没被点过（用户自己切走了）：立刻停止。 */
          if (name === 'guide') {
            var hs = (result && result.steps) || [];
            var hl = hs[hs.length - 1];
            if (hl && hl.exited) { stopTurn('用户退出引导'); return; }
            if (hl && hl.hidden && !hl.clicked) { stopTurn('切换了标签页'); return; }
          }

          /* 有的按钮是「打开新标签页」（target=_blank / window.open）：原页面没变化（页面变后台时 content script
             会提前结束这一步），新 tab 已创建并激活。检测到就把运行目标切到新 tab，照常继续这条 run。
             只有「这一步真的点过」才接管：没点击却变了后台 = 用户自己切走了，不认领。 */
          if (name === 'guide' && !(result && result.navigated)) {
            var sres0 = (result && result.steps) || [];
            var lastStep0 = sres0[sres0.length - 1];
            var newTab = (lastStep0 && lastStep0.clicked) ? takeOpenedTab(tabId, toolStartedAt) : null;
            if (newTab) {
              // 先把运行目标切到新 tab（不等加载完）：接管期间到达的 tabs.onActivated 才不会被当成「切到别的标签页」而停掉
              tabId = newTab.id;
              runTabId = newTab.id;
              var nt = await waitTabComplete(newTab.id, 5000);
              navigated = true;
              result = {
                ok: true, openedTab: true, tabId: newTab.id,
                url: (nt && nt.url) || '', title: (nt && nt.title) || '',
                steps: (result && result.steps) || [],
                message: '点击打开了一个新标签页：' + ((nt && nt.url) || '') + '（已切换到新标签页，这条步骤线到此为止）',
              };
            }
          }
          if (name === 'guide') guideWatch = null;

          finishTool(toolEl, result);
          msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) });
          if (result && (result.drew || result.shot)) needShot = true;
          if (name === 'guide') {
            needShot = true;
            var sres = result && result.steps;
            if (result && (result.navigated || result.openedTab)) {
              stopped = true; // 页面已跳转 / 打开新标签页：这条步骤线到此为止，先回模型
            } else if (!sres || !sres.length) {
              stopped = true; // 失败 / 被取消：后面的工具调用不再执行，先回模型
            } else {
              var lastRes = sres[sres.length - 1];
              if (!lastRes.ok || lastRes.cancelled || lastRes.hidden) stopped = true;
            }
          }
          if (stopped) break;
        }

        if (myTurn !== turnId) return;
        if (stopped) {
          /* 注意：这里不是结束 run——引导失败/取消/被跳转打断，都把结果回给模型让它继续 loop
             （之前这里写成了 done=true; break;，导致点完按钮跳转后 Agent 停住不继续）。*/
          if (navigated) {
            // 页面已换：重新拿新页面的信息，再以 <agent_status> 把新页面交底给模型
            var ni = await pullInfo(tabId);
            if (ni) {
              info = ni;
              msgs.push({ role: 'user', content: agentStatus(ni) });
            }
          }
        }
        if (needShot) {
        await sleep(80);
        if (navigated) {
          // 新页面还在加载：等一等再截，不然截到的是白屏
          await waitTabComplete(tabId, 5000);
          await sleep(120);
        }
        var s = null;
        try { s = await capturePage(); } catch (e) { addNote('截图失败：' + e.message); }
        if (s) {
          lastShot = s;
          msgs.push({
            role: 'user',
            content: [
              { type: 'text', text: '[自动截图：操作后的当前页面 ' + s.w + '×' + s.h + ' 像素]' },
              { type: 'image_url', image_url: { url: s.url } },
            ],
          });
        } else {
          msgs.push({ role: 'user', content: '[截图失败，无法查看绘制结果]' });
        }
      }
    }

    if (myTurn !== turnId) return;
    if (!done) {
      var view2 = createStreamView(turn);
      var rr = await callModel({ messages: msgs, tools: [] }, view2, signal);
      view2.finish();
      if (rr.message && rr.message.usage) setContextUsage(rr.message.usage);
      finalText = rr.message.content || '';
      if (rr.notice) addNote(rr.notice);
      if (!finalText) addNote('已到最大步数（' + MAX_STEPS + '），先停在这里。');
    }

    history.push({ role: 'user', content: text });
    history.push({ role: 'assistant', content: finalText || '（已在页面上标注）' });
    if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
    pendingUserText = null;
    saveSession();
    } finally {
      if (myTurn === turnId) {
        runTabId = null;
        pendingUserText = null;
        // 蒙版生命周期 = Agent 一次 run：run 结束（最终回答 / 出错 / 到达上限）就把蒙版、聚光、标注整层清掉
        sendTab(tabId, { type: 'mp:clear' }).catch(function () {});
      }
    }
  }

  async function sendText(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text || busy) return;
    if (!settings.apiKey) { openSettings(); addNote('先点右上角 ⚙ 填 API Key'); return; }
    var tab = await activeTab();
    if (!tab || tab.id == null || /^(chrome|edge|about|devtools)/.test(tab.url || '')) {
      addNote('当前标签页不支持（浏览器内置页面或商店页）');
      return;
    }
    if (/^file:/.test(tab.url || '')) {
      addNote('file:// 页面：请到 chrome://extensions → ezbrowser 详情里打开「允许访问文件网址」，或换成普通 http(s) 页面');
      return;
    }
    input.value = '';
    fitInput();
    addUser(text);
    busy = true;
    updateSendBtn();
    var turn = addTurn();
    var myTurn = ++turnId;
    currentAbort = new AbortController();
    try {
      await runTurn(text, turn, tab.id, myTurn, currentAbort.signal);
    } catch (e) {
      if (myTurn === turnId && e.name !== 'AbortError') addNote('出错了：' + ((e && e.message) || e));
    } finally {
      if (myTurn === turnId) {
        busy = false;
        currentAbort = null;
        updateSendBtn();
      }
    }
  }

  async function clearChat() {
    var tabId = runTabId;
    if (busy) {
      turnId++;
      if (currentAbort) { try { currentAbort.abort(); } catch (e) {} }
      currentAbort = null;
      busy = false;
      updateSendBtn();
    }
    // 新对话 = 清上下文 + 清当前页上的蒙版/标注
    if (tabId == null) {
      var t = await activeTab();
      if (t && t.id != null) tabId = t.id;
    }
    if (tabId != null) {
      try { await sendTab(tabId, { type: 'mp:clear' }); } catch (e) {}
    }
    history = [];
    pendingUserText = null;
    lastShot = null;
    contextUsage = null;
    renderCtx();
    saveSession();
    msgsBox.innerHTML = emptyHTML;
    bindSug();
  }

  /* 打断一轮（用户点停止 / 切换标签页）：
     - 中断模型请求与页面上的引导；
     - 对话记录里补入本轮的用户消息（还没入过 history）+ 一条 user 角色的 <end_reason> 块（停止原因 / 停止时间）。 */
  function stopTurn(reason) {
    if (!busy) return;
    reason = reason || '用户主动停止';
    turnId++;
    if (currentAbort) { try { currentAbort.abort(); } catch (e) {} }
    currentAbort = null;
    var tabId = runTabId;
    runTabId = null;
    if (tabId != null) {
      // 通知页面：取消等待中的引导步骤 + 撤掉遮罩 + 清掉标注（停止 = run 结束）
      chrome.tabs.sendMessage(tabId, { type: 'mp:clear' }, function () { void chrome.runtime.lastError; });
    }
    busy = false;
    updateSendBtn();
    if (activeTool) { try { finishTool(activeTool, { ok: true, message: '已停止' }); } catch (e) {} activeTool = null; }
    var ut = pendingUserText;
    pendingUserText = null;
    if (ut) history.push({ role: 'user', content: ut });
    var endText = endReasonText(reason);
    history.push({ role: 'user', content: endText });
    if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
    saveSession();
    addUserEndReason(endText);
  }

  function fmtTokens(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
  }

  /* 上下文窗口用量：已用 = 上一次模型响应的 prompt + completion；窗口 = 设置里的 contextWindow */
  function renderCtx() {
    if (!pillCtx) return;
    var win = Math.max(1000, Number(settings.contextWindow) || DEFAULTS.contextWindow);
    var used = contextUsage ? (contextUsage.prompt + contextUsage.completion) : 0;
    var ratio = Math.min(1, used / win);
    ctxRing.style.strokeDashoffset = String(37.7 * (1 - ratio));
    ctxText.textContent = fmtTokens(used) + ' / ' + fmtTokens(win);
    pillCtx.classList.toggle('warn', ratio >= 0.7 && ratio < 0.9);
    pillCtx.classList.toggle('danger', ratio >= 0.9);
    var pct = (used / win * 100).toFixed(1);
    pillCtx.title = contextUsage
      ? '上下文窗口用量：' + used.toLocaleString() + ' / ' + win.toLocaleString() + ' tokens（' + pct + '%）\n上次请求 prompt ' + contextUsage.prompt.toLocaleString() + ' + 回复 ' + contextUsage.completion.toLocaleString() + '\n点击可修改上下文窗口大小'
      : '上下文窗口：' + win.toLocaleString() + ' tokens（尚未收到模型用量）\n点击可修改上下文窗口大小';
  }

  function setContextUsage(u) {
    if (!u) return;
    contextUsage = { prompt: u.prompt || 0, completion: u.completion || 0, total: u.total || 0 };
    renderCtx();
    saveSession();
  }

  // ── 共享会话持久化（chrome.storage.local: ezbrowser.session）──

  function saveSession() {
    var o = {};
    o[SESSION_KEY] = { history: history.slice(-MAX_HISTORY), contextUsage: contextUsage, updatedAt: Date.now(), writer: INSTANCE_ID };
    try { chrome.storage.local.set(o); } catch (e) {}
  }

  function loadSession(s) {
    if (!s) return;
    if (Array.isArray(s.history)) history = s.history.slice(-MAX_HISTORY);
    contextUsage = s.contextUsage || null;
    renderCtx();
  }

  // 把共享历史渲染回消息区（侧边栏新建 / 重载恢复时）
  function restoreTranscript() {
    msgsBox.innerHTML = emptyHTML;
    bindSug();
    for (var i = 0; i < history.length; i++) {
      var m = history[i];
      if (m.role === 'user') {
        if (isEndReason(m)) addUserEndReason(m.content);
        else addUser(m.content);
      } else if (m.role === 'assistant') {
        var t = addTurn();
        var md = el('div', 'md');
        md.innerHTML = mdToHtml(m.content || '');
        t.appendChild(md);
      }
    }
    if (history.length) { var e = document.getElementById('empty'); if (e) e.remove(); }
    scrollToEnd();
  }

  function updateSendBtn() {
    sendBtn.disabled = busy ? false : !input.value.trim();
    sendBtn.classList.toggle('stop', busy);
    sendBtn.title = busy ? '停止' : '发送 (Enter)';
    sendBtn.innerHTML = busy
      ? '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-5 5 5"/></svg>';
  }

  function fitInput() {
    input.style.height = 'auto';
    // 最小 30px：与发送按钮同高，单行时文字在输入框里垂直居中
    input.style.height = (input.value ? Math.min(160, Math.max(30, input.scrollHeight)) : 30) + 'px';
  }

  // ── 设置 ──

  function openSettings() {
    settingsBox.classList.remove('hidden');
    document.getElementById('set-base').value = settings.baseUrl;
    document.getElementById('set-key').value = settings.apiKey;
    document.getElementById('set-model').value = settings.model;
    document.getElementById('set-ctx').value = settings.contextWindow || DEFAULTS.contextWindow;
  }

  function saveSettings() {
    settings.baseUrl = document.getElementById('set-base').value.trim() || DEFAULTS.baseUrl;
    settings.apiKey = document.getElementById('set-key').value.trim();
    settings.model = document.getElementById('set-model').value.trim() || DEFAULTS.model;
    var cw = parseInt(document.getElementById('set-ctx').value, 10);
    settings.contextWindow = (cw && cw >= 1000) ? cw : DEFAULTS.contextWindow;
    settingsBox.classList.add('hidden');
    modelName.textContent = settings.model;
    renderCtx();
    saveStorage();
  }

  function saveStorage() {
    var o = {};
    // 保存设置（附截图功能已移除）
    o.maskpilot = { baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model, contextWindow: settings.contextWindow };
    chrome.storage.local.set(o);
  }

  function bindSug() {
    msgsBox.querySelectorAll('.sug').forEach(function (btn) {
      btn.addEventListener('click', function () { sendText(btn.dataset.sug); });
    });
  }

  function init() {
    emptyHTML = msgsBox.innerHTML;
    sendBtn.addEventListener('click', function () {
      if (busy) { stopTurn('用户主动停止'); return; }
      sendText(input.value);
    });
    input.addEventListener('input', function () { fitInput(); updateSendBtn(); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) sendText(input.value); }
    });
    bindSug();
    pillModel.addEventListener('click', openSettings);
    pillCtx.addEventListener('click', openSettings);
    document.getElementById('btn-settings').addEventListener('click', openSettings);
    document.getElementById('set-close').addEventListener('click', function () { settingsBox.classList.add('hidden'); });
    document.getElementById('set-save').addEventListener('click', saveSettings);
    document.getElementById('btn-newchat').addEventListener('click', function () { void clearChat(); });
    updateSendBtn();

    // 侧边栏按窗口共享（所有 tab 共用一个会话框）。Agent 操作「当前激活的 tab」：
    // 切到别的 tab 就停掉正在跑的 Agent；但如果是 Agent 点击打开了新标签页（recentTabs 里有它），不停止，交给 runTurn 接管。
    try {
      chrome.windows.getCurrent(function (w) { if (w && w.id != null) myWindowId = w.id; });
    } catch (e) {}
    try {
      chrome.tabs.onCreated.addListener(function (tab) {
        if (!tab || tab.id == null) return;
        recentTabs.push({ id: tab.id, windowId: tab.windowId, openerTabId: tab.openerTabId, ts: Date.now() });
        var cut = Date.now() - 15000;
        recentTabs = recentTabs.filter(function (x) { return x.ts >= cut; });
      });
    } catch (e) {}
    try {
      chrome.tabs.onActivated.addListener(function (info) {
        if (myWindowId != null && info.windowId !== myWindowId) return;
        if (!busy || info.tabId === runTabId) return;
        // 引导点击可能刚打开并切到了新标签页（tabs.onCreated / onActivated 的到达顺序不保证，
        // 接管也要等 guide 返回后才登记）：先等一拍再判定——是引导点开的新标签页就交给 runTurn 接管，
        // 否则（用户切到了别的 tab）立刻停止。
        var myTurn = turnId;
        setTimeout(function () {
          if (myTurn !== turnId || !busy) return;
          if (info.tabId === runTabId) return; // 期间已被接管
          if (isGuideOpenedTab(info.tabId)) return; // 点击打开的新标签页：交给 runTurn 里的接管逻辑
          stopTurn('切换了标签页');
        }, 200);
      });
    } catch (e) {}

    // 蒙版上的「退出引导」按钮（content script 发来的）：停掉本轮对话
    try {
      chrome.runtime.onMessage.addListener(function (msg, sender) {
        if (!msg || msg.type !== 'mp:exit-guide') return;
        if (!busy) return;
        if (sender && sender.tab && sender.tab.id != null && runTabId != null && sender.tab.id !== runTabId) return;
        stopTurn('用户退出引导');
      });
    } catch (e) {}

    chrome.storage.local.get(['maskpilot', SESSION_KEY], function (r) {
      if (r && r.maskpilot) settings = Object.assign({}, DEFAULTS, r.maskpilot);
      if (r && r[SESSION_KEY]) loadSession(r[SESSION_KEY]);
      modelName.textContent = settings.model;
      renderCtx();
      if (history.length) restoreTranscript(); // 恢复共享会话的对话记录
      if (!settings.apiKey) openSettings();
    });

    // 共享会话：别的窗口（或别的面板实例）写入历史时同步过来
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes[SESSION_KEY]) return;
        var v = changes[SESSION_KEY].newValue;
        if (!v || v.writer === INSTANCE_ID) return; // 自己写的
        if (busy) return;
        history = Array.isArray(v.history) ? v.history.slice(-MAX_HISTORY) : [];
        contextUsage = v.contextUsage || null;
        renderCtx();
        restoreTranscript();
      });
    } catch (e) {}
  }

  init();
})();
