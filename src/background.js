// Service worker：当前标签页截图（模型请求由侧边栏页面直接流式发出）+ 图标打开原生侧边栏
// + 每个 tab 一个独立的侧边栏 Agent 窗口（sidePanel.setOptions 按 tab 绑定 sidepanel.html）。
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(function () {});

function enablePanel(tabId) {
  if (tabId == null) return;
  try {
    chrome.sidePanel.setOptions({ tabId: tabId, path: 'src/sidepanel.html', enabled: true }).catch(function () {});
  } catch (e) {}
}

chrome.tabs.onCreated.addListener(function (tab) { enablePanel(tab && tab.id); });
chrome.tabs.onUpdated.addListener(function (tabId) { enablePanel(tabId); });
chrome.runtime.onInstalled.addListener(function () {
  chrome.tabs.query({}, function (tabs) { (tabs || []).forEach(function (t) { enablePanel(t.id); }); });
});
chrome.runtime.onStartup.addListener(function () {
  chrome.tabs.query({}, function (tabs) { (tabs || []).forEach(function (t) { enablePanel(t.id); }); });
});

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg) return;
  if (msg.type === 'mp:capture') {
    chrome.tabs.captureVisibleTab(sender.tab ? sender.tab.windowId : undefined, { format: 'png' }).then(
      function (dataUrl) { sendResponse({ ok: true, dataUrl: dataUrl }); },
      function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    );
    return true;
  }
});
