/**
 * background.js - Background Service Worker
 * 负责：
 * 1. 扩展安装/更新时的初始化
 * 2. 消息路由和代理
 * 3. 存储管理
 */

// ============ 扩展安装/更新事件 ============
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    console.log('[YT字幕翻译] 扩展已安装');

    // 设置默认配置
    chrome.storage.sync.set({
      apiKey: '',
      apiUrl: 'https://api.deepseek.com/v1/chat/completions',
      modelName: 'deepseek-chat',
      displayMode: 'bilingual',
      translationEnabled: true,
      fontSize: 18,
      bgOpacity: 0.7,
      glossary: '',
    });
  } else if (details.reason === 'update') {
    console.log('[YT字幕翻译] 扩展已更新到版本', chrome.runtime.getManifest().version);
  }
});

// ============ 消息处理 ============
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case 'GET_SETTINGS':
      chrome.storage.sync.get(null, (result) => {
        sendResponse(result);
      });
      return true;

    case 'SAVE_SETTINGS':
      chrome.storage.sync.set(message.settings, () => {
        sendResponse({ success: true });
        // 通知content script更新设置
        notifyContentScript({ type: 'UPDATE_SETTINGS', settings: message.settings });
      });
      return true;

    case 'TOGGLE_TRANSLATION':
      chrome.storage.sync.set({ translationEnabled: message.enabled }, () => {
        notifyContentScript({
          type: 'TOGGLE_TRANSLATION',
          enabled: message.enabled,
        });
        sendResponse({ success: true });
      });
      return true;

    case 'GET_CONTENT_STATS':
      // 从content script获取统计信息
      getActiveTab().then(tab => {
        if (tab) {
          chrome.tabs.sendMessage(tab.id, { type: 'GET_STATS' }, (response) => {
            if (chrome.runtime.lastError) {
              sendResponse({ error: '无法连接到内容脚本' });
            } else {
              sendResponse(response);
            }
          });
        } else {
          sendResponse({ error: '未找到活动标签页' });
        }
      });
      return true;

    default:
      break;
  }
});

/**
 * 向当前活动的YouTube标签页发送消息
 * @param {Object} message
 */
async function notifyContentScript(message) {
  const tab = await getActiveTab();
  if (tab) {
    chrome.tabs.sendMessage(tab.id, message).catch(() => {
      // content script可能还未加载
    });
  }
}

/**
 * 获取当前活动的YouTube标签页
 * @returns {Promise<chrome.tabs.Tab|null>}
 */
async function getActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
      url: 'https://www.youtube.com/watch*',
    });
    return tab || null;
  } catch {
    return null;
  }
}

// ============ 存储变化监听 ============
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync') {
    console.log('[YT字幕翻译] 设置变化:', Object.keys(changes).join(', '));
  }
});
