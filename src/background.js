// Service worker：当前标签页截图（模型请求由侧边栏页面直接流式发出）+ 图标打开原生侧边栏。
// 侧边栏按「窗口」共享：全局配置一次路径（不带 tabId），同一窗口内所有 tab 共用同一个侧边栏文档
// ——会话历史因此天然共享（切 tab 不换会话），Agent 总是操作当前激活的 tab。
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(function () {});

function configurePanel() {
  try {
    chrome.sidePanel.setOptions({ path: 'src/sidepanel.html', enabled: true }).catch(function () {});
  } catch (e) {}
}
configurePanel();
chrome.runtime.onInstalled.addListener(configurePanel);
chrome.runtime.onStartup.addListener(configurePanel);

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
