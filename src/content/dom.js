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

  // 顶层视口坐标（iframe 内元素叠加各层 frame 的偏移）
  function absRect(el) {
    var r = el.getBoundingClientRect();
    var left = r.left, top = r.top, width = r.width, height = r.height;
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    while (win && win.frameElement) {
      var fr = win.frameElement.getBoundingClientRect();
      left += fr.left; top += fr.top;
      win = win.frameElement.ownerDocument && win.frameElement.ownerDocument.defaultView;
    }
    return { left: left, top: top, width: width, height: height, right: left + width, bottom: top + height };
  }

  function styleOf(el) {
    var view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    return view.getComputedStyle(el);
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

  MP.Dom = { queryAll: queryAll, queryOne: queryOne, absRect: absRect, styleOf: styleOf, selectorOf: selectorOf };
})();
