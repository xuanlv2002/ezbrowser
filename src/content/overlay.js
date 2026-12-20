// 引导蒙版层（MP.Overlay）
//   busy  ：全屏遮罩 + 顶部提示胶囊（AI 思考 / 执行中，禁止页面点击）
//   step  ：全屏遮罩只留目标元素的一个「洞」（洞内可点真实页面元素）+ 高亮圈 + 文字标签 + 可选按钮
//   idle  ：无
// 点击反馈：蒙版按钮点击 = 点击目标元素（共享点击）；点击后自动观察 DOM 变化 / URL 跳转，
// 把结果作为这一步的返回值（guide 工具的结果）。
(function () {
  var MP = (window.MP = window.MP || {});
  if (MP.Overlay) return;
  var Z = 2147483646;

  var root = null, dimEl, busyBlk, pillEl, pillTxt, spotEl, spotDim, tipbox, tipEl, btnEl, exitEl, blks = [];
  var folRaf = 0, stepEl = null, lastHole = null;
  var cancelFn = null; // 当前等待用户点击的步骤的取消函数

  var STYLE = [
    '#maskpilot-ui{position:fixed!important;inset:0!important;z-index:' + Z + '!important;pointer-events:none!important;overflow:hidden!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif!important;text-align:left!important;}',
    '#maskpilot-ui div,#maskpilot-ui button,#maskpilot-ui span,#maskpilot-ui i{box-sizing:border-box!important;margin:0!important;letter-spacing:normal!important;text-transform:none!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;font-family:inherit!important;}',
    '#mp-dim{position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;background:rgba(6,8,12,.46)!important;opacity:0!important;transition:opacity .24s ease;pointer-events:none!important;}',
    '#mp-dim.on{opacity:1!important;pointer-events:auto!important;}',
    '#mp-spot{position:absolute!important;display:none;border-radius:12px!important;pointer-events:none!important;opacity:0!important;transition:opacity .24s ease;box-shadow:0 0 0 2px rgba(255,255,255,.95),0 0 0 5px #3b82f6,0 0 22px 4px rgba(59,130,246,.5)!important;}',
    '#mp-spot.on{opacity:1!important;}',
    /* 聚光压暗层：用 clip-path(evenodd) 在压暗上镂出洞（引导目标 + 当前高亮框），框内内容保持明亮可见 */
    '#mp-spotdim{position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;display:none;background:rgba(6,8,12,.52)!important;opacity:0!important;transition:opacity .24s ease;pointer-events:none!important;}',
    '#mp-spotdim.on{opacity:1!important;}',
    '#mp-busyblk{position:absolute!important;inset:0!important;display:none;pointer-events:auto!important;background:transparent!important;}',
    '.mp-blk{position:absolute!important;display:none;pointer-events:auto!important;background:transparent!important;}',
    '#mp-tipbox{position:absolute!important;display:none;flex-direction:column!important;align-items:center!important;gap:8px!important;pointer-events:none!important;}',
    '#mp-tip{display:none;max-width:380px!important;padding:8px 14px!important;border-radius:10px!important;background:rgba(15,17,23,.93)!important;color:#fff!important;font-size:15px!important;font-weight:600!important;line-height:1.35!important;text-align:center!important;box-shadow:0 6px 22px rgba(0,0,0,.35)!important;white-space:pre-wrap!important;animation:mp-tip-in .3s ease-out;}',
    '@keyframes mp-tip-in{0%{opacity:0;transform:translateY(6px)}100%{opacity:1;transform:translateY(0)}}',
    '#mp-btn{display:none;pointer-events:auto!important;align-items:center!important;justify-content:center!important;padding:9px 22px!important;border:0!important;border-radius:999px!important;background:#2563eb!important;color:#fff!important;font-size:15px!important;font-weight:700!important;line-height:1.2!important;cursor:pointer!important;box-shadow:0 8px 24px rgba(37,99,235,.45)!important;animation:mp-pop .26s ease-out;animation-delay:.14s;animation-fill-mode:both;}',
    '#mp-btn:hover{background:#1d4ed8!important;}',
    '#mp-btn:active{transform:scale(.96)!important;}',
    '@keyframes mp-pop{0%{transform:scale(.82);opacity:0}100%{transform:scale(1);opacity:1}}',
    '#mp-btn.mp-shake{animation:mp-shake .38s ease!important;}',
    '@keyframes mp-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-5px)}50%{transform:translateX(5px)}75%{transform:translateX(-3px)}}',
    '#mp-pill{position:absolute!important;left:50%!important;top:14px!important;transform:translateX(-50%)!important;display:none;align-items:center!important;gap:8px!important;padding:8px 14px!important;border-radius:999px!important;background:rgba(20,22,28,.92)!important;color:#fff!important;font-size:13px!important;line-height:1!important;white-space:nowrap!important;box-shadow:0 6px 20px rgba(0,0,0,.32)!important;}',
    '#mp-pill i{display:inline-block!important;width:9px!important;height:9px!important;border-radius:50%!important;background:#3b82f6!important;animation:mp-ping 1.2s ease-out infinite;}',
    '@keyframes mp-ping{0%{box-shadow:0 0 0 0 rgba(59,130,246,.7)}100%{box-shadow:0 0 0 8px rgba(59,130,246,0)}}',
    '#mp-exit{position:absolute!important;right:14px!important;top:14px!important;display:none;align-items:center!important;gap:5px!important;padding:7px 13px!important;border:1px solid rgba(255,255,255,.22)!important;border-radius:999px!important;background:rgba(20,22,28,.88)!important;color:#fff!important;font-size:12.5px!important;font-weight:600!important;line-height:1.1!important;cursor:pointer!important;pointer-events:auto!important;box-shadow:0 4px 14px rgba(0,0,0,.3)!important;}',
    '#mp-exit:hover{background:rgba(34,38,48,.96)!important;}',
    '#mp-exit:active{transform:scale(.96)!important;}',
  ].join('\n');

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function nextFrames(n) {
    return new Promise(function (resolve) {
      var k = n || 1;
      function tick() { if (--k <= 0) resolve(); else requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
    });
  }
  function inView(r) { return r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight; }

  function ensure() {
    if (root) return root;
    var st = document.createElement('style');
    st.id = 'maskpilot-ui-style';
    st.textContent = STYLE;
    (document.head || document.documentElement).appendChild(st);

    root = document.createElement('div');
    root.id = 'maskpilot-ui';
    root.innerHTML = [
      '<div id="mp-dim"></div>',
      '<div id="mp-busyblk"></div>',
      '<div id="mp-spotdim"></div>',
      '<div id="mp-spot"></div>',
      '<div class="mp-blk" data-k="t"></div>',
      '<div class="mp-blk" data-k="b"></div>',
      '<div class="mp-blk" data-k="l"></div>',
      '<div class="mp-blk" data-k="r"></div>',
      '<div id="mp-tipbox"><div id="mp-tip"></div><button id="mp-btn" type="button"></button></div>',
      '<div id="mp-pill"><i></i><span id="mp-pill-t"></span></div>',
      '<button id="mp-exit" type="button">退出引导</button>',
    ].join('');
    document.documentElement.appendChild(root);

    dimEl = root.querySelector('#mp-dim');
    busyBlk = root.querySelector('#mp-busyblk');
    pillEl = root.querySelector('#mp-pill');
    pillTxt = root.querySelector('#mp-pill-t');
    spotEl = root.querySelector('#mp-spot');
    spotDim = root.querySelector('#mp-spotdim');
    tipbox = root.querySelector('#mp-tipbox');
    tipEl = root.querySelector('#mp-tip');
    btnEl = root.querySelector('#mp-btn');
    exitEl = root.querySelector('#mp-exit');
    blks = Array.prototype.slice.call(root.querySelectorAll('.mp-blk'));

    exitEl.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      requestExit();
    });

    blks.forEach(function (b) {
      // 遮罩区域：拦截点击 / 滚轮，并摇晃按钮提示「点这里」
      b.addEventListener('wheel', function (e) { e.preventDefault(); }, { passive: false });
      b.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
      b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); nudge(); });
    });
    return root;
  }

  function nudge() {
    if (!btnEl || btnEl.style.display === 'none') return;
    btnEl.classList.remove('mp-shake');
    void btnEl.offsetWidth;
    btnEl.classList.add('mp-shake');
  }

  /* ── 压暗层的洞 ──
     #mp-dim（思考遮罩）与 #mp-spotdim（聚光压暗）都用 clip-path(evenodd) 挖洞：
     除了当前引导目标，还把场景里所有高亮框（MP.Scene.holes()）也挖出来，
     不然高亮框住的区域被压灰，框里的字看不清。 */
  function sceneHoles() {
    try { return (MP.Scene && MP.Scene.holes) ? MP.Scene.holes() : []; } catch (e) { return []; }
  }

  function setClip(el, holes, vw, vh) {
    if (!el) return;
    // 用 path(evenodd, ...) 的多个子路径（每个洞一条 M…H…V…Z）：
    // polygon() 多环时 Chrome 会把环首尾连起来，留下一条斜线伪影。
    var subs = [];
    for (var i = 0; i < holes.length; i++) {
      var h = holes[i];
      if (!h) continue;
      var x1 = Math.max(0, h.x), y1 = Math.max(0, h.y);
      var x2 = Math.min(vw, h.x + h.w), y2 = Math.min(vh, h.y + h.h);
      if (x2 - x1 < 1 || y2 - y1 < 1) continue;
      subs.push('M' + x1 + ' ' + y1 + 'H' + x2 + 'V' + y2 + 'H' + x1 + 'Z');
    }
    var s = '';
    if (subs.length) {
      s = 'path(evenodd, "M0 0H' + vw + 'V' + vh + 'H0Z ' + subs.join(' ') + '")';
    }
    if (el._clip !== s) {
      el._clip = s;
      if (s) el.style.setProperty('clip-path', s, 'important');
      else el.style.removeProperty('clip-path');
    }
  }

  function syncClips() {
    var vw = window.innerWidth, vh = window.innerHeight;
    var sh = sceneHoles();
    if (spotDim && spotDim.style.display !== 'none') setClip(spotDim, lastHole ? [lastHole].concat(sh) : sh, vw, vh);
    if (dimEl && dimEl.classList.contains('on')) setClip(dimEl, sh, vw, vh);
  }

  // 压暗层挖的洞会随页面滚动 / 标注变化而变：活跃期间每帧同步一次（只在 busy 或 step 时跑）
  var clipRaf = 0;
  function startClipLoop() {
    if (clipRaf) return;
    var tick = function () {
      clipRaf = 0;
      if (!root) return;
      var busyOn = dimEl.classList.contains('on');
      var stepOn = spotDim && spotDim.style.display !== 'none';
      if (!busyOn && !stepOn) return;
      syncClips();
      clipRaf = requestAnimationFrame(tick);
    };
    clipRaf = requestAnimationFrame(tick);
  }

  /* ── busy 遮罩：AI 思考 / 执行中，禁止页面点击 ──
     不清掉已经画出来的那一步：它留在 dim 上面，Agent 思考时用户还能看到刚才指的地方。 ── */
  function setBusy(on, text) {
    ensure();
    if (on) {
      dimEl.classList.add('on');
      busyBlk.style.display = 'block';
      pillEl.style.display = 'flex';
      pillTxt.textContent = text || 'AI 正在处理…';
      syncClips();
      startClipLoop();
    } else {
      dimEl.classList.remove('on');
      busyBlk.style.display = 'none';
      pillEl.style.display = 'none';
    }
  }

  /* 退出引导：取消当前步骤的等待 + 通知侧边栏停止本轮对话（<end_reason> 写「用户退出引导」） */
  function requestExit() {
    var f = cancelFn;
    cancelFn = null;
    if (f) { try { f('用户退出引导'); } catch (e) {} } else clearStep();
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'mp:exit-guide' }, function () { void chrome.runtime.lastError; });
      }
    } catch (e) {}
  }

  /* ── step 聚光层 ── */
  function clearStep() {
    if (!root) return;
    stopFollow();
    stepEl = null;
    lastHole = null;
    spotEl.classList.remove('on');
    spotEl.style.display = 'none';
    if (spotDim) { spotDim.classList.remove('on'); spotDim.style.display = 'none'; }
    blks.forEach(function (b) { b.style.display = 'none'; });
    tipbox.style.display = 'none';
    tipEl.style.display = 'none';
    btnEl.style.display = 'none';
    if (exitEl) exitEl.style.display = 'none';
    tipEl.textContent = '';
    btnEl.textContent = '';
    btnEl.onclick = null;
  }

  function setBox(el, x, y, w, h) {
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.width = Math.max(0, w) + 'px';
    el.style.height = Math.max(0, h) + 'px';
  }

  function showStep(el, st, onBtnClick) {
    ensure();
    clearStep();
    dimEl.classList.remove('on');
    pillEl.style.display = 'none';
    stepEl = el;

    tipEl.textContent = st.text || '';
    tipEl.style.display = st.text ? 'block' : 'none';
    if (st.button) {
      btnEl.style.display = 'inline-flex';
      btnEl.textContent = st.button;
      btnEl.onclick = function (e) { e.preventDefault(); e.stopPropagation(); if (onBtnClick) onBtnClick(); };
    }
    tipbox.style.display = (st.text || st.button) ? 'flex' : 'none';
    exitEl.style.display = 'inline-flex';
    spotEl.style.display = 'block';
    spotDim.style.display = 'block';
    blks.forEach(function (b) { b.style.display = 'block'; });
    place(true);
    requestAnimationFrame(function () {
      if (stepEl === el) { spotEl.classList.add('on'); spotDim.classList.add('on'); }
    });
    startClipLoop();
    startFollow();
  }

  function place(force) {
    if (!stepEl || !stepEl.isConnected) return;
    var r = MP.Dom.absRect(stepEl);
    var vw = window.innerWidth, vh = window.innerHeight;
    var pad = 6;
    var x = clamp(Math.round(r.left - pad), 0, vw), y = clamp(Math.round(r.top - pad), 0, vh);
    var x2 = clamp(Math.round(r.right + pad), 0, vw), y2 = clamp(Math.round(r.bottom + pad), 0, vh);
    if (x2 - x < 8) { var cx = clamp(Math.round(r.left + r.width / 2), 4, vw - 4); x = cx - 4; x2 = cx + 4; }
    if (y2 - y < 8) { var cy = clamp(Math.round(r.top + r.height / 2), 4, vh - 4); y = cy - 4; y2 = cy + 4; }
    var hole = { x: x, y: y, w: x2 - x, h: y2 - y };
    if (force || !lastHole || lastHole.x !== hole.x || lastHole.y !== hole.y || lastHole.w !== hole.w || lastHole.h !== hole.h) {
      lastHole = hole;
      setBox(spotEl, hole.x, hole.y, hole.w, hole.h);
      setBox(blks[0], 0, 0, vw, hole.y);
      setBox(blks[1], 0, hole.y + hole.h, vw, vh - hole.y - hole.h);
      setBox(blks[2], 0, hole.y, hole.x, hole.h);
      setBox(blks[3], hole.x + hole.w, hole.y, vw - hole.x - hole.w, hole.h);
      if (tipbox.style.display !== 'none') {
        var bw = tipbox.offsetWidth, bh = tipbox.offsetHeight;
        var left = clamp(hole.x + hole.w / 2 - bw / 2, 8, Math.max(8, vw - bw - 8));
        var top = hole.y + hole.h + 12;
        if (top + bh > vh - 8) top = hole.y - 12 - bh;
        if (top < 8) top = clamp(hole.y + hole.h + 12, 8, Math.max(8, vh - bh - 8));
        tipbox.style.left = Math.round(left) + 'px';
        tipbox.style.top = Math.round(top) + 'px';
      }
    }
    syncClips();
  }

  function startFollow() {
    stopFollow();
    var tick = function () {
      folRaf = 0;
      if (!stepEl) return;
      if (!stepEl.isConnected) return; // 元素没了：停住，不再追位置
      place(false);
      folRaf = requestAnimationFrame(tick);
    };
    folRaf = requestAnimationFrame(tick);
  }
  function stopFollow() {
    if (folRaf) { try { cancelAnimationFrame(folRaf); } catch (e) {} folRaf = 0; }
  }

  /* 目标是不是「选文件」类元素：file input / 包含 file input 的 label / for 指向 file input 的 label。
     这类元素不能由脚本代点：一点就弹出系统文件选择框（模态、脚本拿不到结果、页面也不会有变化）。 */
  function isUploadElement(el) {
    try {
      if (!el) return false;
      if (el.tagName === 'INPUT' && String(el.type).toLowerCase() === 'file') return true;
      if (el.querySelector && el.querySelector('input[type="file"]')) return true;
      var lb = el.closest && el.closest('label');
      if (lb && lb.control && lb.control.tagName === 'INPUT' && String(lb.control.type).toLowerCase() === 'file') return true;
      if (el.htmlFor) {
        var c = document.getElementById(el.htmlFor);
        if (c && c.tagName === 'INPUT' && String(c.type).toLowerCase() === 'file') return true;
      }
    } catch (e) {}
    return false;
  }

  /* ── 单个步骤：画出来 → 有按钮则等点击并观察结果 ── */
  async function runStep(st) {
    st = st || {};
    var sel = st.selector;
    var el = null;
    try { el = sel ? MP.Dom.queryOne(sel) : null; } catch (e) { return { ok: false, error: '选择器无效：' + sel }; }
    if (!el) return { ok: false, error: '找不到元素：' + sel };

    // 可见锚点：目标本身看不见（如 opacity:0 的隐藏 file input）时，聚光打在它看得见的祖先容器上，
    // 免得光圈画在一个用户根本看不到、位置还莫名其妙的地方；el 仍用于实际交互（focus/取值/点击）。
    var anchor = el;
    try { if (MP.Dom.visibleAnchor) anchor = MP.Dom.visibleAnchor(el); } catch (e) {}

    var r = MP.Dom.absRect(anchor);
    if (r.width < 1 || r.height < 1 || !inView(r)) {
      try { anchor.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) { try { anchor.scrollIntoView(); } catch (e2) {} }
      await nextFrames(3);
      r = MP.Dom.absRect(anchor);
    }
    if (r.width < 1 || r.height < 1) return { ok: false, error: '元素不可见：' + sel };

    // 手动步骤（st.manual 或目标是选文件类元素）：不代点，用户自己在聚光里操作（比如点上传按钮、选文件），
    // 做完点蒙版按钮确认；等待期间记录页面有没有变化，确认后一并返回。
    if (st.manual || isUploadElement(el)) {
      return await new Promise(function (resolve) {
        var finished = false, started = Date.now(), mutated = false, mo = null;
        var btnText = st.button || '我已完成，继续';

        function end(res) {
          if (finished) return;
          finished = true;
          cancelFn = null;
          if (mo) { try { mo.disconnect(); } catch (e) {} }
          clearStep();
          resolve(res);
        }
        function confirm() {
          end({
            ok: true, manual: true, done: true, changed: mutated,
            url: location.href, title: document.title, ms: Date.now() - started,
          });
        }

        try {
          mo = new MutationObserver(function (ms) {
            for (var i = 0; i < ms.length; i++) {
              var t = ms[i].target;
              if (root && t && (t === root || root.contains(t))) continue;
              mutated = true; break;
            }
          });
          mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
        } catch (e) { mo = null; }

        showStep(anchor, { text: st.text, button: btnText }, confirm);
        cancelFn = function (reason) { end({ ok: false, cancelled: true, exited: !!reason, error: reason || '已取消' }); };
      });
    }

    // 无按钮、也不是输入型/手动型：纯粹展示这一步，画完立刻返回——它留在屏幕上直到下一步绘制替换它，
    // 或本次 run 结束（sidepanel 在 run 结束时发 mp:clear）统一清掉。
    if (!st.button && !st.input) {
      showStep(anchor, { text: st.text });
      return { ok: true, drawn: true };
    }

    // 输入型步骤（st.input）：把聚光开在输入框上、聚焦它，等用户填完再点蒙版按钮确认（默认「填好了，继续」）。
    // 阻塞等待（不像无按钮步骤那样自动往下走）；结果带上用户填的值。
    if (st.input) {
      return await new Promise(function (resolve) {
        var finished = false, started = Date.now();
        var btnText = st.button || '填好了，继续';

        function readValue() {
          var v = '';
          try {
            if (typeof el.value === 'string') v = el.value;
            else if (el.isContentEditable) v = el.innerText || '';
            else if (el.getAttribute) v = el.getAttribute('value') || '';
          } catch (e) {}
          return v;
        }
        function end(res) {
          if (finished) return;
          finished = true;
          cancelFn = null;
          clearStep();
          resolve(res);
        }
        function confirm() {
          var v = readValue();
          end({
            ok: true, input: true, value: v, filled: String(v).trim() !== '',
            url: location.href, title: document.title, ms: Date.now() - started,
          });
        }

        showStep(anchor, { text: st.text, button: btnText }, confirm);
        // 焦点直接给到输入框：用户不用先点一下就能打字
        try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
        cancelFn = function (reason) { end({ ok: false, cancelled: true, exited: !!reason, error: reason || '已取消' }); };
      });
    }

    // 有按钮：等用户点击（蒙版按钮 / 洞里的真实元素），点击后观察页面变化
    return await new Promise(function (resolve) {
      var finished = false, mo = null, quiet = null, hard = null, poll = null;
      var beforeUrl = location.href, mutated = false, started = Date.now();
      var via = '';

      function isOwn(m) {
        var t = m.target;
        return !!(t && root && (t === root || root.contains(t)));
      }
      function end(res) {
        if (finished) return;
        finished = true;
        if (mo) { try { mo.disconnect(); } catch (e) {} }
        clearTimeout(quiet); clearTimeout(hard); clearInterval(poll);
        document.removeEventListener('click', onDocClick, true);
        document.removeEventListener('visibilitychange', onVis);
        cancelFn = null;
        clearStep();
        resolve(res);
      }
      function finish(v, hidden) {
        if (finished) return;
        var urlChanged = location.href !== beforeUrl;
        end({
          // via 为空 = 没看到点击（比如用户直接切走了 tab、页面变后台），clicked 跟着为 false
          ok: true, via: v || '', clicked: !!v, changed: mutated || urlChanged, urlChanged: urlChanged,
          hidden: !!hidden,
          url: location.href, title: document.title, ms: Date.now() - started,
        });
      }
      /* 点击后页面变成后台（打开了新标签页 / 用户切走了）：不再苦苦等超时，立刻结束这一步 */
      function onVis() {
        if (document.visibilityState === 'hidden') finish(via, true);
      }
      function startObserve(v) {
        if (mo) return;
        via = v;
        try {
          mo = new MutationObserver(function (ms) {
            for (var i = 0; i < ms.length; i++) { if (!isOwn(ms[i])) { mutated = true; break; } }
            if (mutated) { clearTimeout(quiet); quiet = setTimeout(function () { finish(via); }, 260); }
          });
          mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
        } catch (e) { mo = {}; }
        poll = setInterval(function () { if (location.href !== beforeUrl) mutated = true; }, 80);
        hard = setTimeout(function () { finish(via); }, 1800);
      }
      function onDocClick(e) {
        if (finished || mo) return;
        var t = e.target;
        if (t && (t === el || (el.contains && el.contains(t)))) startObserve('target');
      }
      function trigger() {
        if (finished || mo) return;
        startObserve('button');
        try {
          if (typeof el.click === 'function') el.click();
          else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        } catch (err) {}
      }

      showStep(anchor, { text: st.text, button: st.button }, trigger);
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('visibilitychange', onVis);
      cancelFn = function (reason) { end({ ok: false, cancelled: true, exited: !!reason, error: reason || '已取消' }); };
    });
  }

  /* 无按钮步骤的停留时长（ms）：按文字长度算阅读时间（下限 1.6s），可用 step.dwell 显式覆盖。 */
  function readDwell(st) {
    if (st.dwell != null && isFinite(Number(st.dwell))) return Math.max(0, Number(st.dwell));
    var len = String(st.text || '').length;
    return Math.max(1600, Math.round(600 + 110 * len));
  }

  function summarize(results) {
    var lines = [];
    for (var i = 0; i < results.length; i++) {
      var r = results[i];
      if (!r.ok) { lines.push((i + 1) + '. ✗ ' + (r.error || '失败') + (r.selector ? '（' + r.selector + '）' : '')); continue; }
      if (r.input) {
        lines.push((i + 1) + '. 用户已填写（' + r.selector + '）' + (r.filled ? '：' + JSON.stringify(r.value) : '：留空未填'));
        continue;
      }
      if (r.manual) {
        lines.push((i + 1) + '. 用户自己完成了这一步（' + r.selector + '），' + (r.changed ? '页面有变化' : '页面没看到变化') + '；URL ' + r.url + '；标题 ' + r.title);
        continue;
      }
      if (r.clicked) {
        lines.push((i + 1) + '. 用户点了（' + (r.via === 'button' ? '蒙版按钮' : r.via === 'target' ? '直接点了目标元素' : r.via) + '），' +
          (r.hidden ? '页面变后台（可能打开了新标签页）' : r.changed ? '页面有变化' : '页面没看到变化') + '；URL ' + r.url + '；标题 ' + r.title + (r.urlChanged ? '（已跳转）' : ''));
      } else if (r.hidden) {
        lines.push((i + 1) + '. 页面切到了后台（没看到点击：用户切走了）');
      } else {
        lines.push((i + 1) + '. 已展示（无按钮）' + (r.stayed ? '，留在屏幕上等你下一步' : '，接着进入下一步'));
      }
    }
    return lines.join('\n');
  }

  /* 执行一条规划好的步骤线。
     - input 步骤：阻塞，聚焦输入框等用户填完、点蒙版按钮确认，结果带用户填的值；
     - 有 button 的步骤：阻塞，等用户点击（蒙版按钮 / 洞里的真实元素）并观察页面变化，等到了才进下一步；
     - 无按钮的步骤：画完立即继续下一步（步骤线中间的无按钮步骤短暂停留片刻）；最后一步无按钮则留在屏幕上；
     - 整层蒙版的生命周期 = Agent 一次 run：run 结束时由 sidepanel 发 mp:clear 统一清掉。 */
  async function guide(args) {
    args = args || {};
    var steps = args.steps;
    if (!Array.isArray(steps)) steps = args.selector ? [args] : [];
    if (!steps.length) return { ok: false, message: 'steps 不能为空' };
    if (steps.length > 8) steps = steps.slice(0, 8);
    var results = [];
    for (var i = 0; i < steps.length; i++) {
      var st = steps[i] || {};
      var r;
      try { r = await runStep(st); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      r.step = i + 1;
      r.selector = st.selector;
      var isLast = i === steps.length - 1;
      if (r.drawn && isLast) r.stayed = true;
      results.push(r);
      if (!r.ok) break; // 失败 / 取消 / 用户退出引导：后面的步骤不再执行
      if (r.hidden) break; // 点击后页面切到后台（打开了新标签页）：这条步骤线到此为止
      // 步骤线中间的无按钮/非输入/非手动步骤：按文字长度停留一段阅读时间，再进入下一步（下一步的 showStep 会替换它）
      if (!st.button && !st.input && !st.manual && !isLast) await wait(readDwell(st));
    }
    return { ok: true, steps: results, message: '已执行 ' + results.length + '/' + steps.length + ' 步：\n' + summarize(results) };
  }

  /* 取消当前等待点击的步骤（切 tab / 用户点停止） */
  function cancel() {
    if (cancelFn) { var f = cancelFn; cancelFn = null; try { f(); } catch (e) {} }
    clearStep();
  }
  /* 全部复位：取消 + 去 busy + 清 step */
  function reset() {
    cancel();
    if (root) { dimEl.classList.remove('on'); pillEl.style.display = 'none'; if (busyBlk) busyBlk.style.display = 'none'; }
  }

  function init() {
    if (root) return;
    ensure();
  }

  MP.Overlay = {
    init: init,
    setBusy: setBusy,
    guide: guide,
    cancel: cancel,
    reset: reset,
    _runStep: runStep,
  };
})();
