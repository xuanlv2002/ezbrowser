// 内容脚本入口：初始化蒙版与引导层，响应侧边栏发来的工具调用（截图经 background 调 captureVisibleTab）。
(function () {
  var MP = (window.MP = window.MP || {});
  if (MP._booted) return;
  MP._booted = true;

  MP.Scene.init();
  if (MP.Overlay) MP.Overlay.init();

  function captureRaw() {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage({ type: 'mp:capture' }, function (r) {
        if (chrome.runtime.lastError || !r || !r.ok) return resolve(null);
        resolve(r.dataUrl);
      });
    });
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return;
    if (msg.type === 'mp:info') {
      var vp = MP.Scene.viewport();
      var elements = [];
      try { elements = MP.Tools.index(30); } catch (e) {}
      sendResponse({ title: document.title, url: location.href, vp: vp, marks: MP.Scene.list().length, elements: elements });
      return;
    }
    if (msg.type === 'mp:run') {
      MP.Tools.run(msg.name, msg.args, { capture: captureRaw }).then(sendResponse, function (e) {
        sendResponse({ ok: false, message: String((e && e.message) || e) });
      });
      return true;
    }
    if (msg.type === 'mp:busy') {
      if (MP.Overlay) MP.Overlay.setBusy(!!msg.on, msg.text);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'mp:guideCancel') {
      if (MP.Overlay) MP.Overlay.reset();
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'mp:clear') {
      MP.Scene.clear();
      if (MP.Overlay) MP.Overlay.reset();
      sendResponse({ ok: true });
      return;
    }
  });
})();
