// 工具执行器：所有标注都以 CSS 选择器锚定 DOM 元素，位置由 mask.js 每次重绘时现场测量。
// ctx: { capture: async () => dataURL(原尺寸) }
(function () {
  var MP = (window.MP = window.MP || {});

  function num(v, fallback) { return typeof v === 'number' && isFinite(v) ? v : fallback; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function roundRect(r) { return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }
  function inView(r) { return r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight; }

  function find(selector) {
    if (!selector) return { error: '缺少 selector' };
    var el;
    try { el = MP.Dom.queryOne(selector); } catch (e) { return { error: e.message }; }
    if (!el) return { error: '找不到元素：' + selector };
    return { el: el };
  }

  function ensureVisible(el) {
    var r = MP.Dom.absRect(el);
    if (!inView(r)) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return true;
    }
    return false;
  }

  function waitTick(ms) { return new Promise(function (r) { setTimeout(r, ms || 60); }); }

  /* ── 「AI 直接点」（ui_click）：只允许纯界面操作（展开/折叠/打开下拉/切 tab）──
     会提交表单（POST）或跳转页面的元素一律拒绝：那些必须走 guide 让用户自己点。 */
  function uiClickBlock(el) {
    try {
      if (el.disabled) return '元素被禁用，点不了';
      if (el.tagName === 'INPUT') {
        var t = String(el.type || '').toLowerCase();
        if (t === 'file') return '文件选择框需要用户自己操作（用 guide 的 manual 步骤）';
        if (t === 'submit' || t === 'image' || t === 'reset' || t === 'button') return '表单按钮可能触发提交请求，请用 guide 让用户点';
        if (t === 'checkbox' || t === 'radio') return '勾选可能触发业务逻辑，请用 guide 让用户点';
      }
      if (el.tagName === 'BUTTON') {
        var bt = String(el.getAttribute('type') || '').toLowerCase();
        if (bt === 'submit' || bt === 'reset') return '表单提交/重置按钮可能触发请求，请用 guide 让用户点';
        if (!bt && el.form) return '表单里的按钮默认会提交表单，请用 guide 让用户点';
      }
      var a = (el.closest && el.closest('a[href]')) || null;
      if (a) {
        var href = String(a.getAttribute('href') || '').trim();
        if (href && !/^#/.test(href) && !/^javascript:/i.test(href)) return '链接会跳转页面，请用 guide 让用户点';
        if (a.target === '_blank') return '链接会在新标签页打开，请用 guide 让用户点';
      }
      var txt = String(el.innerText || el.value || (el.getAttribute && (el.getAttribute('aria-label') || '')) || '').replace(/\s+/g, '');
      if (/提交|发布|保存|删除|移除|清空|支付|付款|下单|购买|充值|提现|发送|登录|注册|注销|授权|上传|确定|确认|同意|重置/.test(txt)) {
        return '这个元素文字像提交/破坏性操作（' + clipText(txt, 16) + '），请用 guide 让用户点';
      }
    } catch (e) {}
    return '';
  }

  // 点击后等页面稳定：MutationObserver 看到变动后静默 quietMs 算稳定，最长 hardMs；返回有无变动
  function waitSettle(quietMs, hardMs) {
    return new Promise(function (resolve) {
      var mutated = false, done = false, q = null, hard = null, mo = null;
      function finish() {
        if (done) return; done = true;
        if (mo) { try { mo.disconnect(); } catch (e) {} }
        clearTimeout(q); clearTimeout(hard);
        resolve(mutated);
      }
      try {
        mo = new MutationObserver(function (ms) {
          for (var i = 0; i < ms.length; i++) {
            var t = ms[i].target;
            if (t && t.nodeType === 1 && t.closest && (t.closest('#maskpilot-ui') || t.closest('#maskpilot-canvas'))) continue;
            mutated = true; break;
          }
          if (mutated) { clearTimeout(q); q = setTimeout(finish, quietMs); }
        });
        mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      } catch (e) {}
      hard = setTimeout(finish, hardMs);
    });
  }

  // 截取元素当前画面：先确保在视口内 → 全幅截图 → 按 CSS 像素比例裁切
  async function cropElement(selector, capture) {
    var f = find(selector);
    if (f.error) return f;
    if (ensureVisible(f.el)) { await waitTick(120); }
    var r = MP.Dom.absRect(f.el);
    if (r.width < 4 || r.height < 4) return { error: '元素尺寸为 0：' + selector };
    var full = await capture();
    if (!full) return { error: '截图失败' };
    var img = await new Promise(function (resolve, reject) {
      var i = new Image();
      i.onload = function () { resolve(i); };
      i.onerror = function () { reject(new Error('截图解码失败')); };
      i.src = full;
    });
    var sx = img.naturalWidth / window.innerWidth;
    var sy = img.naturalHeight / window.innerHeight;
    var sw = Math.max(1, Math.round(r.width * sx)), sh = Math.max(1, Math.round(r.height * sy));
    var c = document.createElement('canvas');
    c.width = sw; c.height = sh;
    c.getContext('2d').drawImage(img, Math.round(r.left * sx), Math.round(r.top * sy), sw, sh, 0, 0, sw, sh);
    return { src: c.toDataURL('image/png'), rect: r };
  }

  function clipText(s, n) { return String(s == null ? '' : s).trim().replace(/\s+/g, ' ').slice(0, n); }

  // 收集当前视口内可见的可交互元素（list_elements 与 <agent_status> 的紧凑索引共用）
  function collect(filter, max) {
    filter = String(filter || '').toLowerCase();
    max = clamp(num(max, 60), 1, 150);
    var all = MP.Dom.queryAll('a,button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[contenteditable="true"]');
    var items = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.id === 'maskpilot-canvas' || (el.closest && el.closest('#maskpilot-ui'))) continue;
      var r = MP.Dom.absRect(el);
      if (r.width < 2 || r.height < 2) continue;
      if (!inView(r)) continue;
      // 看不见的元素（display:none / visibility:hidden / opacity:0 及祖先）不列入：
      // 上传组件常把 <input type=file> 设成 opacity:0 丢在容器里，模型选它当目标只会圈到奇怪位置
      if (MP.Dom.isHidden(el)) continue;
      var sel = MP.Dom.selectorOf(el);
      var tag = el.tagName.toLowerCase();
      var text = clipText(el.innerText || el.value || el.placeholder || (el.getAttribute && el.getAttribute('aria-label')) || '', 60);
      if (filter && (sel + ' ' + tag + ' ' + text).toLowerCase().indexOf(filter) < 0) continue;
      items.push({ el: el, r: r, sel: sel, tag: tag, text: text });
      if (items.length >= max) break;
    }
    return items;
  }

  // 紧凑索引（给 <agent_status> 用）：每行一个元素，按从上到下排序，最多 limit 条
  function index(limit) {
    var lim = clamp(num(limit, 30), 1, 60);
    var items = collect('', lim);
    items.sort(function (a, b) { return (a.r.top - b.r.top) || (a.r.left - b.r.left); });
    var lines = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var b = roundRect(it.r);
      var line = it.tag + ' [' + it.sel + '] @' + b.x + ',' + b.y + ' ' + b.w + '×' + b.h;
      if (it.tag === 'input' || it.tag === 'textarea') line += ' type=' + (it.el.type || 'text');
      if (it.text) line += ' "' + clipText(it.text, 30) + '"';
      lines.push(line);
    }
    return lines;
  }

  var ACTIONS = {
    guide: function (args) {
      if (!MP.Overlay) return { ok: false, message: '引导层未加载' };
      return MP.Overlay.guide(args || {});
    },

    list_elements: function (args) {
      var items = collect(args.filter, num(args.max, 60));
      var lines = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var b = roundRect(it.r);
        var line = it.tag + ' [' + it.sel + '] @' + b.x + ',' + b.y + ' ' + b.w + '×' + b.h;
        if (it.tag === 'input' || it.tag === 'textarea') line += ' type=' + (it.el.type || 'text');
        if (it.text) line += ' "' + it.text + '"';
        if (it.tag === 'a' && it.el.href) line += ' -> ' + String(it.el.href).slice(0, 100);
        lines.push(line);
      }
      var vp = MP.Scene.viewport();
      return { ok: true, message: '视口 ' + vp.w + '×' + vp.h + '，滚动 (' + Math.round(vp.scrollX) + ',' + Math.round(vp.scrollY) + ')，共 ' + lines.length + ' 个元素：\n' + (lines.join('\n') || '(没有匹配的元素)') };
    },

    read_text: function (args) {
      var max = clamp(num(args.max, 4000), 100, 12000);
      var el = document.body;
      if (args.selector) {
        var f = find(args.selector);
        if (f.error) return { ok: false, message: f.error };
        el = f.el;
      }
      var text = (el.innerText || el.textContent || '').trim().replace(/\n{3,}/g, '\n\n');
      var b = roundRect(MP.Dom.absRect(el));
      return { ok: true, message: '矩形 @' + b.x + ',' + b.y + ' ' + b.w + '×' + b.h + '\n' + text.slice(0, max) };
    },

    highlight: function (args) {
      var els;
      try { els = MP.Dom.queryAll(args.selector); } catch (e) { return { ok: false, message: e.message }; }
      if (!els.length) return { ok: false, message: '找不到元素：' + args.selector };
      // 目标看不见（opacity:0 的隐藏输入等）→ 改圈它可见的祖先把，而不是圈在一个用户看不到的位置
      var anchor = els[0];
      try { anchor = MP.Dom.visibleAnchor(els[0]); } catch (e) {}
      var useSel = args.selector;
      if (anchor !== els[0]) {
        try {
          var as = MP.Dom.selectorOf(anchor);
          var q = as ? MP.Dom.queryAll(as) : [];
          if (as && q.length) { els = q; useSel = as; }
        } catch (e) {}
      }
      var first = els[0];
      if (!inView(MP.Dom.absRect(first))) first.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      MP.Scene.add({ type: 'box', selector: useSel, pad: num(args.pad, 6), color: args.color, anim: args.anim, fill: !!args.fill });
      var b = roundRect(MP.Dom.absRect(first));
      return { ok: true, drew: true, message: '已框选 ' + Math.min(els.length, 10) + ' 个元素，首个矩形 @' + b.x + ',' + b.y + ' ' + b.w + '×' + b.h };
    },

    arrow: function (args) {
      var a = find(args.from), b = find(args.to);
      if (a.error) return { ok: false, message: a.error };
      if (b.error) return { ok: false, message: b.error };
      var ra = MP.Dom.absRect(a.el), rb = MP.Dom.absRect(b.el);
      if (!inView(ra) && !inView(rb)) {
        a.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        return { ok: false, message: '两个元素都不在视口内，已滚动到 from 元素，请重试' };
      }
      MP.Scene.add({ type: 'arrow', from: args.from, to: args.to, color: args.color, anim: args.anim });
      return { ok: true, drew: true, message: '已画箭头：' + args.from + ' → ' + args.to };
    },

    label: function (args) {
      var f = find(args.selector);
      if (f.error) return { ok: false, message: f.error };
      if (ensureVisible(f.el)) return { ok: false, message: '元素不在视口内，已滚动过去，请重试' };
      if (args.text == null || String(args.text) === '') return { ok: false, message: '缺少 text' };
      MP.Scene.add({
        type: 'text', selector: args.selector, text: String(args.text),
        side: args.side || 'top', size: num(args.size, 18), color: args.color, anim: args.anim,
      });
      return { ok: true, drew: true, message: '已在 ' + args.selector + ' 的' + ({ top: '上方', bottom: '下方', left: '左侧', right: '右侧' }[args.side || 'top']) + '写文字' };
    },

    zoom: async function (args, ctx) {
      var scale = clamp(num(args.scale, 1.5), 1, 3);
      var cropped = await cropElement(args.selector, ctx.capture);
      if (cropped.error) return { ok: false, message: cropped.error };
      var r = cropped.rect;
      var w = Math.round(r.width * scale), h = Math.round(r.height * scale);
      var vw = window.innerWidth, vh = window.innerHeight;
      if (w > vw * 0.8) { w = Math.round(vw * 0.8); h = Math.round(h * (w / (r.width * scale))); }
      if (h > vh * 0.6) { h = Math.round(vh * 0.6); w = Math.round(w * (h / (r.height * scale))); }
      MP.Scene.add({ type: 'image', selector: args.selector, side: args.side, w: w, h: h, src: cropped.src, color: args.color });
      return { ok: true, drew: true, message: '已放大 ' + args.selector + '（' + w + '×' + h + '），贴在' + ({ top: '上方', bottom: '下方', left: '左侧', right: '右侧' }[args.side] || '空位一侧') };
    },

    scroll_to: async function (args) {
      var f = find(args.selector);
      if (f.error) return { ok: false, message: f.error };
      f.el.scrollIntoView({ block: args.block || 'center', inline: 'nearest', behavior: 'instant' });
      await waitTick(120);
      return { ok: true, shot: true, message: '已滚动到 ' + args.selector };
    },

    /* AI 直接点击：展开/折叠、打开下拉、切 tab 等纯界面操作（不提交表单、不跳转、不碰写接口）。 */
    ui_click: async function (args) {
      var f = find(args.selector);
      if (f.error) return { ok: false, message: f.error };
      var el = f.el;
      if (MP.Dom.isHidden(el)) return { ok: false, message: '元素不可见：' + args.selector };
      var why = uiClickBlock(el);
      if (why) return { ok: false, message: why + '（ui_click 只用于展开/折叠/下拉/切 tab 这类纯界面操作）' };
      if (ensureVisible(el)) await waitTick(120);
      var urlBefore = location.href;
      var settled = waitSettle(220, 1300);
      try {
        if (typeof el.click === 'function') el.click();
        else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } catch (e) { return { ok: false, message: String((e && e.message) || e) }; }
      var mutated = await settled;
      var urlChanged = location.href !== urlBefore;
      var changed = mutated || urlChanged;
      return {
        ok: true, clicked: true, shot: true, changed: changed, urlChanged: urlChanged,
        url: location.href, title: document.title,
        message: '已直接点击 ' + args.selector + '，' + (changed ? '页面有变化' : '页面没看到变化') + '；接下来可 list_elements / highlight / guide',
      };
    },

    clear_marks: function () { MP.Scene.clear(); return { ok: true, drew: true, message: '已清空蒙版' }; },

    undo_mark: function () {
      var u = MP.Scene.undo();
      return { ok: true, drew: true, message: u ? '已撤销最近一个标注' : '蒙版上没有标注可撤销' };
    },

    take_screenshot: function () { return { ok: true, shot: true, message: '已截图' }; },
  };

  async function run(name, args, ctx) {
    var fn = ACTIONS[name];
    if (!fn) return { ok: false, message: '未知工具：' + name };
    try { return await fn(args || {}, ctx || {}); }
    catch (e) { return { ok: false, message: String((e && e.message) || e) }; }
  }

  MP.Tools = { run: run, names: Object.keys(ACTIONS), index: index, collect: collect };
})();
