/**
 * popup.js - 设置面板脚本
 * 管理设置的读取、保存和UI交互
 */

document.addEventListener('DOMContentLoaded', async () => {
  // ============ 元素引用 ============
  const els = {
    translationToggle: document.getElementById('translationToggle'),
    apiKey: document.getElementById('apiKey'),
    toggleApiKey: document.getElementById('toggleApiKey'),
    apiUrl: document.getElementById('apiUrl'),
    modelName: document.getElementById('modelName'),
    fontSize: document.getElementById('fontSize'),
    fontSizeValue: document.getElementById('fontSizeValue'),
    bgOpacity: document.getElementById('bgOpacity'),
    bgOpacityValue: document.getElementById('bgOpacityValue'),
    glossary: document.getElementById('glossary'),
    saveBtn: document.getElementById('saveBtn'),
    saveStatus: document.getElementById('saveStatus'),
    // 状态显示
    statusLang: document.getElementById('statusLang'),
    statusCache: document.getElementById('statusCache'),
    statusApi: document.getElementById('statusApi'),
    statusFail: document.getElementById('statusFail'),
  };

  // ============ 加载已保存的设置 ============
  const defaults = {
    apiKey: '',
    apiUrl: 'https://api.deepseek.com/v1/chat/completions',
    modelName: 'deepseek-chat',
    displayMode: 'bilingual',
    translationEnabled: true,
    fontSize: 18,
    bgOpacity: 0.7,
    glossary: '',
  };

  chrome.storage.sync.get(Object.keys(defaults), (stored) => {
    const settings = { ...defaults, ...stored };

    // 填充表单
    els.translationToggle.checked = settings.translationEnabled;
    els.apiKey.value = settings.apiKey || '';
    els.apiUrl.value = settings.apiUrl || defaults.apiUrl;
    els.modelName.value = settings.modelName || defaults.modelName;
    els.fontSize.value = settings.fontSize;
    els.fontSizeValue.textContent = settings.fontSize;
    els.bgOpacity.value = Math.round(settings.bgOpacity * 100);
    els.bgOpacityValue.textContent = Math.round(settings.bgOpacity * 100);
    els.glossary.value = settings.glossary || '';

    // 设置显示模式单选框
    const modeRadio = document.querySelector(`input[name="displayMode"][value="${settings.displayMode}"]`);
    if (modeRadio) modeRadio.checked = true;
  });

  // ============ 事件绑定 ============

  // API Key显示/隐藏切换
  els.toggleApiKey.addEventListener('click', () => {
    if (els.apiKey.type === 'password') {
      els.apiKey.type = 'text';
    } else {
      els.apiKey.type = 'password';
    }
  });

  // 字体大小滑块
  els.fontSize.addEventListener('input', () => {
    els.fontSizeValue.textContent = els.fontSize.value;
  });

  // 背景透明度滑块
  els.bgOpacity.addEventListener('input', () => {
    els.bgOpacityValue.textContent = els.bgOpacity.value;
  });

  // 翻译总开关
  els.translationToggle.addEventListener('change', () => {
    const enabled = els.translationToggle.checked;
    chrome.runtime.sendMessage({
      type: 'TOGGLE_TRANSLATION',
      enabled: enabled,
    });
  });

  // 保存按钮
  els.saveBtn.addEventListener('click', async () => {
    const displayMode = document.querySelector('input[name="displayMode"]:checked')?.value || 'bilingual';

    const settings = {
      apiKey: els.apiKey.value.trim(),
      apiUrl: els.apiUrl.value.trim() || defaults.apiUrl,
      modelName: els.modelName.value.trim() || defaults.modelName,
      displayMode: displayMode,
      translationEnabled: els.translationToggle.checked,
      fontSize: parseInt(els.fontSize.value, 10),
      bgOpacity: parseInt(els.bgOpacity.value, 10) / 100,
      glossary: els.glossary.value,
    };

    // 保存到storage
    chrome.storage.sync.set(settings, () => {
      // 显示保存成功提示
      els.saveStatus.textContent = '✓ 已保存';
      els.saveStatus.classList.add('visible');
      setTimeout(() => {
        els.saveStatus.classList.remove('visible');
      }, 2000);

      // 通知content script
      chrome.runtime.sendMessage({
        type: 'SAVE_SETTINGS',
        settings: settings,
      });
    });
  });

  // ============ 状态轮询 ============
  function updateStatus() {
    chrome.runtime.sendMessage({ type: 'GET_CONTENT_STATS' }, (response) => {
      if (chrome.runtime.lastError || !response || response.error) {
        els.statusLang.textContent = '未连接';
        return;
      }

      const langNames = {
        'en': '英语 🇬🇧',
        'ja': '日语 🇯🇵',
        'ko': '韩语 🇰🇷',
        'zh': '中文 🇨🇳',
        'unknown': '未知',
        '': '检测中...',
      };

      els.statusLang.textContent = langNames[response.detectedLanguage] || response.detectedLanguage || '检测中...';
      els.statusCache.textContent = response.cacheHits || 0;
      els.statusApi.textContent = response.apiCalls || 0;
      els.statusFail.textContent = response.translationFailures || 0;

      // 失败数高亮
      if (response.translationFailures > 0) {
        els.statusFail.classList.add('has-error');
      } else {
        els.statusFail.classList.remove('has-error');
      }
    });
  }

  // 每2秒更新一次状态
  updateStatus();
  setInterval(updateStatus, 2000);
});
