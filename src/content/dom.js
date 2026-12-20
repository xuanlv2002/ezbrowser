// 深查询与选择器生成：穿透 shadow DOM 与同源 iframe，坐标折算到顶层视口。
(function () {
  var MP = (window.MP = window.MP || {});

  function collectRoots() {
    var out = [document];
    (function walk(root) {
      var all;
      try { all = root.querySelectorAll('*'); } catch (e) { return; }
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (el.id === 'maskpilot-canvas') continue;
        if (el.shadowRoot) { out.push(el.shadowRoot); walk(el.shadowRoot); }
        if (el.tagName === 'IFRAME') {
          var doc = null;
          try { doc = el.contentDocument; } catch (e) {}
          if (doc) { out.push(doc); walk(doc); }
        }
      }
    })(document);
    return out;
  }

  // 先走原生 querySelectorAll 快路径（99% 页面不需要深查询）；没有命中再穿透 shadow DOM / iframe 慢路径
  function queryAll(selector) {
    var direct;
    try { direct = document.querySelectorAll(selector); } catch (e) { throw new Error('选择器无效：' + selector); }
    if (direct.length) return Array.prototype.slice.call(direct);
    var res = [];
    var roots = collectRoots();
    for (var i = 0; i < roots.length; i++) {
      var found;
      try { found = roots[i].querySelectorAll(selector); } catch (e) { throw new Error('选择器无效：' + selector); }
      for (var j = 0; j < found.length; j++) res.push(found[j]);
    }
    return res;
  }

  function queryOne(selector) {
    var direct;
    try { direct = document.querySelector(selector); } catch (e) { throw new Error('选择器无效：' + selector); }
    if (direct) return direct;
    var roots = collectRoots();
    for (var i = 0; i < roots.length; i++) {
      var found;
      try { found = roots[i].querySelector(selector); } catch (e) { throw new Error('选择器无效：' + selector); }
      if (found) return found;
    }
    return null;
  }

  // 找承载某个子文档的 iframe（挂在 shadow root 里的 iframe，window.frameElement 往往是 null，只能自己找）
  function findFrameEl(doc) {
    if (!doc) return null;
    var todo = [document];
    while (todo.length) {
      var root = todo.pop();
      var ifs = [];
      try { ifs = root.querySelectorAll('iframe,frame'); } catch (e) {}
      for (var i = 0; i < ifs.length; i++) {
        var f = ifs[i];
        var cd = null;
        try { cd = f.contentDocument; } catch (e) {}
        if (cd && cd === doc) return f;
      }
      // 继续搜 shadow root（不往别的 iframe 文档里挖，速度优先）
      var all = [];
      try { all = root.querySelectorAll('*'); } catch (e) {}
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot) todo.push(all[j].shadowRoot);
      }
      if (root === document) {
        for (var k = 0; k < ifs.length; k++) {
          var c2 = null;
          try { c2 = ifs[k].contentDocument; } catch (e) {}
          if (c2 && c2 !== doc) todo.push(c2);
        }
      }
    }
    return null;
  }

  // 顶层视口坐标（iframe 内元素叠加各层 frame 的偏移）
  function absRect(el) {
    var r = el.getBoundingClientRect();
    var left = r.left, top = r.top, width = r.width, height = r.height;
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    var guard = 0;
    while (win && win !== window && guard++ < 8) {
      var fe = win.frameElement || findFrameEl(win.document);
      if (!fe) break;
      var fr = fe.getBoundingClientRect();
      left += fr.left + (fe.clientLeft || 0); top += fr.top + (fe.clientTop || 0);
      var nd = fe.ownerDocument;
      win = (nd && nd.defaultView) || null;
    }
    return { left: left, top: top, width: width, height: height, right: left + width, bottom: top + height };
  }

  function styleOf(el) {
    var view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    return view.getComputedStyle(el);
  }

  // 这个元素（含任一祖先）是不是“看不见的”：display:none / visibility:hidden / opacity:0
  function isHidden(el) {
    var n = el;
    var guard = 0;
    while (n && n.nodeType === 1 && guard++ < 40) {
      var st;
      try { st = styleOf(n); } catch (e) { break; }
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return true;
      n = n.parentElement || (n.parentNode && n.parentNode.host) || null;
    }
    return false;
  }

  /* 给用户看/指的“可见锚点”：上传组件常把 <input type=file> 设成 opacity:0 丢在容器里，
     这种元素用户根本看不到（位置也可能是容器布局的副产物）。遇到看不见的目标就往上找第一个
     看得见、有尺寸的祖先（聚光 / 高亮都打在这个可见区域上）。 */
  function visibleAnchor(el) {
    if (!el) return el;
    var n = el;
    var guard = 0;
    while (n && n.nodeType === 1 && guard++ < 12) {
      var r = n.getBoundingClientRect();
      if (r.width >= 4 && r.height >= 4 && !isHidden(n)) return n;
      n = n.parentElement || (n.parentNode && n.parentNode.host) || null;
    }
    return el;
  }

  function cssEsc(v) { return String(v).replace(/"/g, '&quot;'); }
  function cssId(id) { try { return '#' + (window.CSS && CSS.escape ? CSS.escape(id) : id); } catch (e) { return '#' + id; } }
  function isUnique(sel) { try { return queryAll(sel).length === 1; } catch (e) { return false; } }

  // 生成唯一选择器：#id > [name] > [aria-label] > [placeholder] > nth-of-type 路径
  function selectorOf(el) {
    var tag = el.tagName.toLowerCase();
    if (el.id && isUnique(cssId(el.id))) return cssId(el.id);
    var name = el.getAttribute && el.getAttribute('name');
    if (name && isUnique(tag + '[name="' + cssEsc(name) + '"]')) return tag + '[name="' + cssEsc(name) + '"]';
    var aria = el.getAttribute && el.getAttribute('aria-label');
    if (aria && isUnique(tag + '[aria-label="' + cssEsc(aria) + '"]')) return tag + '[aria-label="' + cssEsc(aria) + '"]';
    var ph = el.getAttribute && el.getAttribute('placeholder');
    if (ph && isUnique(tag + '[placeholder="' + cssEsc(ph) + '"]')) return tag + '[placeholder="' + cssEsc(ph) + '"]';
    var parts = [];
    var n = el;
    for (var i = 0; i < 5 && n && n !== el.ownerDocument.body; i++) {
      var parent = n.parentElement;
      if (!parent) break;
      var same = [];
      for (var k = 0; k < parent.children.length; k++) if (parent.children[k].tagName === n.tagName) same.push(parent.children[k]);
      parts.unshift(same.length > 1 ? n.tagName.toLowerCase() + ':nth-of-type(' + (same.indexOf(n) + 1) + ')' : n.tagName.toLowerCase());
      n = parent;
    }
    return parts.join(' > ');
  }

  MP.Dom = { queryAll: queryAll, queryOne: queryOne, absRect: absRect, styleOf: styleOf, selectorOf: selectorOf, isHidden: isHidden, visibleAnchor: visibleAnchor };
})();
