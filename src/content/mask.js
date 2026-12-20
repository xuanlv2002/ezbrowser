// 蒙版渲染层：整屏透明 canvas，pointer-events:none，纯渲染不吃页面交互。
// 标注锚定在 DOM 元素上（CSS 选择器），每次重绘用 getBoundingClientRect 现场换算视口坐标——
// 滚动、缩放、侧边栏压缩页面宽度引起的重排都能自动跟随。
(function () {
  var MP = (window.MP = window.MP || {});
  // 幂等：内容脚本可能被注入两次（manifest 声明 + sidepanel 的 executeScript 重试）。
  // 重复执行会重置本闭包里的 canvas/ctx（变成 null）→ 之后 highlight 直接报“Cannot read properties of null (reading 'style')”。
  if (MP.Scene) return;
  // 标注层（highlight / arrow / label / zoom）必须在引导蒙版层（MP.Overlay，2147483646）之**上**：
  // 引导的聚光是用 box-shadow 把洞外整片压暗的，若标注在蒙版下面，被压暗的圈框会发灰、文字也看不见。
  // canvas 是 pointer-events:none，盖在上面不会挡任何点击。
  var Z = 2147483647;
  var DPR = Math.min(window.devicePixelRatio || 1, 2);

  var COLORS = {
    red: '#ff3b30',
    orange: '#ff9500',
    yellow: '#ffd60a',
    green: '#34c759',
    blue: '#0a84ff',
    purple: '#af52de',
    pink: '#ff2d92',
    white: '#ffffff',
    black: '#111111',
  };

  var canvas = null;
  var ctx = null;
  var marks = [];
  var seq = 0;
  var rafId = 0;
  var sizeRaf = 0;
  var imgCache = new Map();

  // 没有标注时把 canvas 隐藏并释放 buffer：空状态下对页面零合成开销
  // （全屏 canvas 即使透明也会在每次滚动/重绘时参与合成，重页面很吃性能）
  function show(flag) {
    canvas.style.setProperty('display', flag ? 'block' : 'none', 'important');
  }

  function hideCanvas() {
    if (!canvas) return;
    show(false);
    if (canvas.width !== 0) { canvas.width = 0; canvas.height = 0; }
  }

  function setSize() {
    var w = window.innerWidth, h = window.innerHeight;
    canvas.width = Math.round(w * DPR);
    canvas.height = Math.round(h * DPR);
    canvas.style.setProperty('width', w + 'px', 'important');
    canvas.style.setProperty('height', h + 'px', 'important');
  }

  function viewport() {
    return {
      w: window.innerWidth,
      h: window.innerHeight,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      docW: Math.max(document.documentElement.scrollWidth, window.innerWidth),
      docH: Math.max(document.documentElement.scrollHeight, window.innerHeight),
    };
  }

  function addMark(input) {
    var m = Object.assign({}, input, { id: 'm' + (++seq) });
    if (m.color && COLORS[m.color]) m.color = COLORS[m.color];
    if (!m.color) m.color = COLORS.red;
    if (m.anim === 'none') m.anim = '';
    marks.push(m);
    ensureCanvas();
    if (m.anim) ensureLoop();
    redraw();
    return m;
  }

  function ensureCanvas() {
    if (!canvas) init(); // 保险：init 还没跑（或 canvas 被清）时懒加载
    show(true);
    var w = Math.round(window.innerWidth * DPR), h = Math.round(window.innerHeight * DPR);
    if (canvas.width !== w || canvas.height !== h) setSize();
  }

  function clear() { marks = []; hideCanvas(); }

  function undo() { var m = marks.pop() || null; redraw(); return m; }

  function loadImage(src) {
    if (imgCache.has(src)) return imgCache.get(src);
    var img = new Image();
    img.onload = function () { redraw(); };
    img.onerror = function () { img._failed = true; redraw(); };
    img.src = src;
    imgCache.set(src, img);
    return img;
  }

  function alphaFor(m, t) {
    if (m.anim === 'blink') return 0.3 + 0.7 * Math.abs(Math.sin(t / 280));
    if (m.anim === 'pulse') return 0.7 + 0.3 * Math.abs(Math.sin(t / 460));
    return 1;
  }

  function roundRect(c, x, y, w, h, r) {
    r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function query(selector) {
    if (!selector || !MP.Dom) return [];
    try { return MP.Dom.queryAll(selector); } catch (e) { return []; }
  }

  function inView(r) {
    return r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function textFont(size) {
    return '700 ' + size + 'px -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  }

  function textBox(c, m, size) {
    var padX = size * 0.55, padY = size * 0.3;
    c.save();
    c.font = textFont(size);
    var lines = String(m.text == null ? '' : m.text).split('\n');
    var lh = size * 1.35;
    var wmax = 0;
    for (var i = 0; i < lines.length; i++) wmax = Math.max(wmax, c.measureText(lines[i]).width);
    c.restore();
    return { lines: lines, lh: lh, padX: padX, padY: padY, w: wmax + padX * 2, h: lines.length * lh + padY * 2 };
  }

  function drawBoxRect(c, m, t, x, y, w, h) {
    var lw = m.width || 4;
    c.save();
    c.globalAlpha = alphaFor(m, t);
    roundRect(c, x, y, w, h, 8);
    if (m.fill) {
      c.fillStyle = m.color;
      c.globalAlpha *= 0.14;
      c.fill();
      c.globalAlpha = alphaFor(m, t);
    }
    c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = lw + 3; c.stroke();
    c.strokeStyle = m.color; c.lineWidth = lw; c.stroke();
    c.restore();
  }

  function drawArrowSeg(c, m, t, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var len = Math.hypot(dx, dy) || 1;
    var ux = dx / len, uy = dy / len;
    var head = Math.min(26, Math.max(12, len * 0.3));
    var lw = m.width || 4;
    var ex = x2 - ux * head * 0.85, ey = y2 - uy * head * 0.85;

    c.save();
    c.globalAlpha = alphaFor(m, t);
    c.lineCap = 'round';
    c.lineJoin = 'round';

    if (m.anim === 'dash') {
      c.setLineDash([12, 9]);
      c.lineDashOffset = -(t / 28) % 21;
    }
    c.beginPath(); c.moveTo(x1, y1); c.lineTo(ex, ey);
    c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = lw + 3; c.stroke();
    c.strokeStyle = m.color; c.lineWidth = lw; c.stroke();
    c.setLineDash([]);

    var ang = Math.atan2(dy, dx);
    var a1 = ang + Math.PI * 0.82, a2 = ang - Math.PI * 0.82;
    c.beginPath();
    c.moveTo(x2, y2);
    c.lineTo(x2 + Math.cos(a1) * head, y2 + Math.sin(a1) * head);
    c.lineTo(x2 + Math.cos(ang) * -head * 0.55, y2 + Math.sin(ang) * -head * 0.55);
    c.lineTo(x2 + Math.cos(a2) * head, y2 + Math.sin(a2) * head);
    c.closePath();
    c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 3; c.stroke();
    c.fillStyle = m.color; c.fill();
    c.restore();
  }

  function edgePoint(r, dirX, dirY) {
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var tx = dirX !== 0 ? (r.width / 2) / Math.abs(dirX) : Infinity;
    var ty = dirY !== 0 ? (r.height / 2) / Math.abs(dirY) : Infinity;
    var k = Math.min(tx, ty);
    return { x: cx + dirX * k, y: cy + dirY * k };
  }

  function placeText(c, m, r) {
    var size = clamp(m.size || 18, 12, 48);
    var b = textBox(c, m, size);
    var vw = window.innerWidth, vh = window.innerHeight, gap = 10;
    var side = m.side || 'top';
    var cx, cy;
    if (side === 'top') { cx = r.left + r.width / 2; cy = r.top - gap - b.h / 2; }
    else if (side === 'bottom') { cx = r.left + r.width / 2; cy = r.bottom + gap + b.h / 2; }
    else if (side === 'left') { cx = r.left - gap - b.w / 2; cy = r.top + r.height / 2; }
    else { cx = r.right + gap + b.w / 2; cy = r.top + r.height / 2; }
    if (inView(r)) {
      cx = clamp(cx, b.w / 2 + 4, vw - b.w / 2 - 4);
      cy = clamp(cy, b.h / 2 + 4, vh - b.h / 2 - 4);
    }
    return { cx: cx, cy: cy, b: b, size: size };
  }

  function drawTextAt(c, m, t, r) {
    var p = placeText(c, m, r);
    c.save();
    c.globalAlpha = alphaFor(m, t);
    roundRect(c, p.cx - p.b.w / 2, p.cy - p.b.h / 2, p.b.w, p.b.h, Math.min(12, p.b.h / 2));
    c.fillStyle = 'rgba(17,17,17,0.86)';
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = m.color;
    c.stroke();
    c.fillStyle = '#ffffff';
    c.font = textFont(p.size);
    c.textBaseline = 'top';
    c.textAlign = 'center';
    var top = p.cy - p.b.h / 2 + p.b.padY;
    for (var j = 0; j < p.b.lines.length; j++) {
      c.fillText(p.b.lines[j], p.cx, top + j * p.b.lh + (p.b.lh - p.size) * 0.25);
    }
    c.restore();
  }

  function placeImage(m, r) {
    var w = m.w, h = m.h;
    var vw = window.innerWidth, vh = window.innerHeight, gap = 18;
    var side = m.side;
    if (!side) {
      if (r.right + gap + w <= vw) side = 'right';
      else if (r.left - gap - w >= 0) side = 'left';
      else if (r.bottom + gap + h <= vh) side = 'bottom';
      else side = 'top';
    }
    var cx, cy;
    if (side === 'right') { cx = r.right + gap + w / 2; cy = r.top + r.height / 2; }
    else if (side === 'left') { cx = r.left - gap - w / 2; cy = r.top + r.height / 2; }
    else if (side === 'bottom') { cx = r.left + r.width / 2; cy = r.bottom + gap + h / 2; }
    else { cx = r.left + r.width / 2; cy = r.top - gap - h / 2; }
    if (inView(r)) {
      cx = clamp(cx, w / 2 + 4, vw - w / 2 - 4);
      cy = clamp(cy, h / 2 + 4, vh - h / 2 - 4);
    }
    return { x: cx - w / 2, y: cy - h / 2 };
  }

  function drawImageAt(c, m, t, r) {
    var img = loadImage(m.src);
    var p = placeImage(m, r);
    c.save();
    c.globalAlpha = alphaFor(m, t);
    if (img._failed) {
      roundRect(c, p.x, p.y, m.w, m.h, 8);
      c.fillStyle = 'rgba(17,17,17,0.8)'; c.fill();
      c.fillStyle = '#fff'; c.font = '600 13px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('图片无法加载', p.x + m.w / 2, p.y + m.h / 2);
    } else if (img.complete && img.naturalWidth > 0) {
      c.save();
      roundRect(c, p.x, p.y, m.w, m.h, 10);
      c.clip();
      c.drawImage(img, p.x, p.y, m.w, m.h);
      c.restore();
      roundRect(c, p.x, p.y, m.w, m.h, 10);
      c.strokeStyle = m.color; c.lineWidth = 2; c.stroke();
    } else {
      roundRect(c, p.x, p.y, m.w, m.h, 8);
      c.fillStyle = 'rgba(120,120,140,0.35)'; c.fill();
    }
    c.restore();
  }

  function resolveEls(m) {
    var sels = m.type === 'arrow' ? [m.from, m.to] : [m.selector];
    var key = sels.join('\n');
    if (m._key === key && m._els && m._els.every(function (el) { return el && el.isConnected; })) return m._els;
    var els = [];
    for (var i = 0; i < sels.length; i++) {
      var list = query(sels[i]);
      if (m.type !== 'box') list = list.slice(0, 1);
      for (var j = 0; j < list.length; j++) els.push(list[j]);
    }
    m._key = key; m._els = els;
    return els;
  }

  /* 当前 box 标注（高亮框）在视口里的矩形（含 pad）：引导蒙版据此在压暗层上挖洞，
     让高亮框住的区域保持明亮——不然被聚光 / 思考遮罩压灰，框里的字看不清。 */
  function boxHoleRects(m) {
    var els = resolveEls(m);
    var pad = m.pad == null ? 6 : m.pad;
    var out = [];
    for (var i = 0; i < els.length && i < 10; i++) {
      var r;
      try { r = MP.Dom.absRect(els[i]); } catch (e) { continue; }
      if (r.width < 2 || r.height < 2) continue;
      var x = r.left - pad, y = r.top - pad, w = r.width + pad * 2, h = r.height + pad * 2;
      if (x + w <= 0 || y + h <= 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
      out.push({ x: x, y: y, w: w, h: h });
    }
    return out;
  }

  function holes() {
    var out = [];
    for (var i = 0; i < marks.length; i++) {
      if (marks[i].type === 'box') out = out.concat(boxHoleRects(marks[i]));
    }
    return out;
  }

  function drawMark(c, m, t) {
    // 每次重绘都先拿缓存的元素引用（文档遍历只在首次/元素脱离文档时做一次）
    var els = resolveEls(m);
    if (!els.length) return;
    if (m.type === 'box') {
      var boxes = els.slice(0, 10);
      var pad = m.pad == null ? 6 : m.pad;
      for (var i = 0; i < boxes.length; i++) {
        var r = MP.Dom.absRect(boxes[i]);
        if (r.width < 2 || r.height < 2) continue;
        drawBoxRect(c, m, t, r.left - pad, r.top - pad, r.width + pad * 2, r.height + pad * 2);
      }
      return;
    }
    if (m.type === 'arrow') {
      var a = els[0], b = els[1];
      if (!a || !b) return;
      var ra = MP.Dom.absRect(a), rb = MP.Dom.absRect(b);
      var ax = ra.left + ra.width / 2, ay = ra.top + ra.height / 2;
      var bx = rb.left + rb.width / 2, by = rb.top + rb.height / 2;
      var dx = bx - ax, dy = by - ay;
      var len = Math.hypot(dx, dy) || 1;
      var ux = dx / len, uy = dy / len;
      var s = edgePoint(ra, ux, uy);
      var e = edgePoint(rb, -ux, -uy);
      drawArrowSeg(c, m, t, s.x, s.y, e.x, e.y);
      return;
    }
    if (m.type === 'text') {
      drawTextAt(c, m, t, MP.Dom.absRect(els[0]));
      return;
    }
    if (m.type === 'image') {
      drawImageAt(c, m, t, MP.Dom.absRect(els[0]));
    }
  }

  function redraw() {
    if (!ctx) { if (marks.length) init(); if (!ctx) return; }
    if (!marks.length) { hideCanvas(); return; }
    if (canvas.style.display === 'none') ensureCanvas();
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    var t = performance.now();
    for (var i = 0; i < marks.length; i++) drawMark(ctx, marks[i], t);
  }

  function ensureLoop() {
    if (rafId) return;
    var tick = function () {
      rafId = 0;
      redraw();
      if (marks.some(function (m) { return m.anim; })) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  // scroll / resize / 重排都只登记「该重绘了」，真正重绘合并到下一帧；
  // 有动效时动画循环本身每帧都在重绘，所以滚动那帧也会跟上
  var dirty = false;
  function scheduleRedraw() {
    if (!marks.length) return;
    if (dirty) return;
    dirty = true;
    requestAnimationFrame(function () {
      dirty = false;
      if (!marks.length) return;
      redraw();
    });
  }

  function init() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.id = 'maskpilot-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'margin:0', 'padding:0', 'border:0',
      'pointer-events:none', 'z-index:' + Z, 'display:none', 'background:transparent',
      'max-width:none', 'max-height:none', 'min-width:0', 'min-height:0',
      'transform:none', 'opacity:1', 'visibility:visible', 'filter:none'
    ].map(function (s) { return s + ' !important'; }).join(';');
    document.documentElement.appendChild(canvas);
    ctx = canvas.getContext('2d');
    // 页面尺寸变化（开合侧边栏会挤窄页面）合并到一帧里统一处理：只改 CSS 尺寸，
    // buffer 重建放到下一次 redraw（还有标注时），空状态零开销
    window.addEventListener('resize', function () {
      if (!marks.length) return;
      if (sizeRaf) return;
      sizeRaf = requestAnimationFrame(function () { sizeRaf = 0; ensureCanvas(); redraw(); });
    }, { passive: true });
    // capture 监听：内部滚动容器（overflow:auto）的 scroll 事件也能收到
    window.addEventListener('scroll', scheduleRedraw, { passive: true, capture: true });
    // 内容动态撑开/重排（图片加载、字体切换）也重绘
    if (typeof ResizeObserver !== 'undefined') {
      var ro = new ResizeObserver(scheduleRedraw);
      ro.observe(document.documentElement);
      if (document.body) ro.observe(document.body);
    }
  }

  MP.Scene = {
    init: init,
    viewport: viewport,
    add: addMark,
    clear: clear,
    undo: undo,
    list: function () { return marks.slice(); },
    holes: holes,
    redraw: redraw,
  };
})();
