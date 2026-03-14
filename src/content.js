/**
 * content.js - 主控脚本
 * 协调字幕捕获、语种检测、预处理、翻译和显示各模块
 * 只在youtube.com/watch页面运行
 */

(() => {
  'use strict';

  // ============ 状态变量 ============
  let _settings = null;          // 用户设置
  let _isActive = false;         // 插件是否激活
  let _currentVideoId = null;    // 当前视频ID
  let _timedTextIndex = 0;       // TimedText模式当前处理到的索引
  let _timeUpdateHandler = null; // video timeupdate事件处理器
  let _prefetchTimer = null;     // 预缓冲定时器
  let _navigationObserver = null;// YouTube SPA导航观察器
  let _processedSubtitles = null;// 预处理后的字幕数据
  let _lastDisplayedIndex = -1;  // 上次显示的字幕索引

  // DOM模式批量缓冲
  let _domBuffer = [];           // DOM模式下累积的字幕文本
  let _domBufferTimer = null;    // DOM批量翻译定时器
  const DOM_BUFFER_DELAY = 800;  // 800ms内的字幕合并为一批
  let _lastDomText = '';         // 上一次DOM模式处理的文本（强去重）

  /**
   * 初始化插件
   */
  async function initialize() {
    logInfo('正在初始化...');

    // 加载设置
    _settings = await getFullSettings();
    logInfo('设置已加载', _settings.displayMode, _settings.translationEnabled ? '翻译开启' : '翻译关闭');

    // 检查是否在YouTube观看页面
    if (!isWatchPage()) {
      logInfo('非观看页面，等待导航...');
      setupNavigationObserver();
      return;
    }

    await startOnWatchPage();
  }

  /**
   * 在观看页面上启动所有功能
   */
  async function startOnWatchPage() {
    const videoId = getVideoId();
    if (!videoId) {
      logWarn('未找到视频ID');
      return;
    }

    // 如果是同一个视频，不重新初始化
    if (videoId === _currentVideoId && _isActive) {
      logInfo('同一视频，跳过重复初始化');
      return;
    }

    // 新视频：重置所有状态
    if (videoId !== _currentVideoId) {
      resetForNewVideo();
      _currentVideoId = videoId;
    }

    logInfo(`开始处理视频: ${videoId}`);

    // 初始化显示系统
    SubtitleDisplay.init(_settings);

    if (!_settings.translationEnabled) {
      logInfo('翻译已关闭，仅初始化显示系统');
      SubtitleDisplay.showYoutubeNativeCaption();
      _isActive = true;
      setupNavigationObserver();
      setupMessageListener();
      return;
    }

    // 初始化字幕捕获
    await SubtitleCapture.init(onDomSubtitleCaptured);

    const mode = SubtitleCapture.getMode();

    if (mode === SubtitleCapture.MODE.TIMED_TEXT) {
      // TimedText模式：预处理完整字幕，启动预缓冲和时间轴跟踪
      const rawData = SubtitleCapture.getTimedTextData();
      _processedSubtitles = SubtitlePreprocessor.fixSentenceBoundaries(rawData);
      logInfo(`字幕预处理完成，共${_processedSubtitles.length}条（原始${rawData.length}条）`);

      startTimedTextMode();
    } else {
      // DOM模式：通过回调函数接收实时字幕
      logInfo('DOM模式已启动，等待字幕...');
    }

    _isActive = true;
    setupNavigationObserver();
    setupMessageListener();

    logInfo('初始化完成');
  }

  // ============ TimedText模式 ============

  /**
   * 启动TimedText模式的时间轴跟踪
   */
  function startTimedTextMode() {
    const video = document.querySelector('video');
    if (!video) {
      setTimeout(startTimedTextMode, 1000);
      return;
    }

    // 监听timeupdate事件
    _timeUpdateHandler = throttle(() => {
      onTimeUpdate(video.currentTime);
    }, 200); // 每200ms检查一次

    video.addEventListener('timeupdate', _timeUpdateHandler);

    // 立即触发一次预缓冲
    prefetchTranslations(video.currentTime);
  }

  /**
   * 视频时间更新时的处理
   * @param {number} currentTime - 当前播放时间（秒）
   */
  function onTimeUpdate(currentTime) {
    if (!_processedSubtitles || _processedSubtitles.length === 0) return;

    // 查找当前时间应显示的字幕
    let currentIndex = -1;
    for (let i = 0; i < _processedSubtitles.length; i++) {
      const sub = _processedSubtitles[i];
      const endTime = sub.startTime + sub.duration;
      if (currentTime >= sub.startTime && currentTime < endTime) {
        currentIndex = i;
        break;
      }
    }

    // 如果找到字幕且与上次不同，显示它
    if (currentIndex >= 0 && currentIndex !== _lastDisplayedIndex) {
      _lastDisplayedIndex = currentIndex;
      const sub = _processedSubtitles[currentIndex];
      displayTimedTextSubtitle(sub, currentIndex);
    } else if (currentIndex === -1 && _lastDisplayedIndex >= 0) {
      // 当前没有字幕（间隙期）
      _lastDisplayedIndex = -1;
      SubtitleDisplay.fadeOut();
    }

    // 定期预缓冲
    if (!_prefetchTimer) {
      _prefetchTimer = setTimeout(() => {
        prefetchTranslations(currentTime);
        _prefetchTimer = null;
      }, 3000); // 每3秒检查一次预缓冲
    }
  }

  /**
   * 显示TimedText模式的字幕
   * @param {Object} sub - 字幕对象
   * @param {number} index - 字幕索引
   */
  async function displayTimedTextSubtitle(sub, index) {
    const lang = LanguageDetector.detect(sub.text);

    // 中文：直接显示原文
    if (lang === 'zh') {
      SubtitleDisplay.showSubtitle(sub.text, sub.text, sub.durationMs);
      return;
    }

    // 不支持的语种
    if (!LanguageDetector.needsTranslation(lang)) {
      SubtitleDisplay.showSubtitle(sub.text, null, sub.durationMs, false, true);
      return;
    }

    // 检查缓存
    const cached = TranslationEngine.getCached(sub.text);
    if (cached) {
      // 计算显示时长
      const nextSub = _processedSubtitles[index + 1];
      const nextStartMs = nextSub ? nextSub.startTimeMs : 0;
      const duration = SubtitleDisplay.calculateDisplayDuration(
        cached, sub.durationMs, nextStartMs, sub.startTimeMs
      );

      SubtitleDisplay.showSubtitle(sub.text, cached, duration);
      return;
    }

    // 没有缓存，先显示原文，然后异步翻译
    SubtitleDisplay.showSubtitle(sub.text, '翻译中...', 0);

    try {
      const results = await TranslationEngine.translate(
        [sub.text], lang, _settings,
        (partial) => {
          // 流式更新
          SubtitleDisplay.updateStreamingTranslation(partial);
        }
      );

      const translated = results[0];
      if (TranslationEngine.isTranslationFailed(translated)) {
        SubtitleDisplay.showSubtitle(sub.text, null, sub.durationMs, true);
      } else {
        const nextSub = _processedSubtitles[index + 1];
        const nextStartMs = nextSub ? nextSub.startTimeMs : 0;
        const duration = SubtitleDisplay.calculateDisplayDuration(
          translated, sub.durationMs, nextStartMs, sub.startTimeMs
        );
        SubtitleDisplay.showSubtitle(sub.text, translated, duration);
      }
    } catch (err) {
      logError('翻译出错:', err);
      SubtitleDisplay.showSubtitle(sub.text, null, sub.durationMs, true);
    }
  }

  /**
   * 预缓冲：提前翻译后续字幕
   * @param {number} currentTime - 当前播放时间
   */
  async function prefetchTranslations(currentTime) {
    if (!_processedSubtitles || !_settings.translationEnabled) return;

    // 获取当前时间之后的5-8条字幕
    const upcoming = [];
    for (let i = 0; i < _processedSubtitles.length && upcoming.length < 8; i++) {
      if (_processedSubtitles[i].startTime > currentTime) {
        // 检查是否已缓存
        if (!TranslationEngine.getCached(_processedSubtitles[i].text)) {
          upcoming.push(_processedSubtitles[i]);
        }
      }
      if (upcoming.length >= 5) break; // 至少5条未缓存的就开始翻译
    }

    if (upcoming.length === 0) return;

    // 检测语种
    const lang = LanguageDetector.detect(upcoming[0].text);
    if (!LanguageDetector.needsTranslation(lang)) return;

    // 创建批次并翻译
    const batches = SubtitlePreprocessor.createBatches(upcoming);

    for (const batch of batches) {
      const texts = batch.map(s => s.text);
      try {
        await TranslationEngine.translate(texts, lang, _settings);
        logInfo(`预缓冲翻译完成: ${texts.length}条`);
      } catch (err) {
        logWarn('预缓冲翻译失败:', err.message);
      }
    }
  }

  // ============ DOM模式 ============

  /**
   * DOM模式字幕回调
   * 增强去重：对比上一次处理的文本，完全相同或仅尾部追加字符时跳过
   * @param {string} text - 捕获到的字幕文本
   * @param {number} timestamp - 时间戳
   */
  function onDomSubtitleCaptured(text, timestamp) {
    if (!_settings.translationEnabled) return;

    // 清理文本
    const cleanText = SubtitlePreprocessor.cleanDomText(text);
    if (!cleanText) return;

    // 强去重：和上一条完全相同则跳过
    if (cleanText === _lastDomText) return;

    // 也跳过仅尾部追加少量字符的情况（YouTube逐字渲染同一句字幕）
    if (_lastDomText && cleanText.startsWith(_lastDomText) && 
        cleanText.length - _lastDomText.length < 5) {
      return;
    }

    _lastDomText = cleanText;

    // 检测语种
    const lang = LanguageDetector.detect(cleanText);

    // 中文：直接显示
    if (lang === 'zh') {
      SubtitleDisplay.showSubtitle(cleanText, cleanText);
      return;
    }

    // 不支持的语种
    if (!LanguageDetector.needsTranslation(lang)) {
      SubtitleDisplay.showSubtitle(cleanText, null, 0, false, true);
      return;
    }

    // 检查缓存
    const cached = TranslationEngine.getCached(cleanText);
    if (cached) {
      SubtitleDisplay.showSubtitle(cleanText, cached);
      return;
    }

    // 加入批量缓冲
    _domBuffer.push({ text: cleanText, timestamp, lang });

    // 重置批量计时器
    if (_domBufferTimer) clearTimeout(_domBufferTimer);

    // 如果缓冲区满了，立即翻译
    if (_domBuffer.length >= SubtitlePreprocessor.BATCH_SIZE_MAX) {
      flushDomBuffer();
      return;
    }

    // 否则等待一小段时间看是否有更多字幕
    _domBufferTimer = setTimeout(flushDomBuffer, DOM_BUFFER_DELAY);

    // 先显示原文
    SubtitleDisplay.showSubtitle(cleanText, '翻译中...');
  }

  /**
   * 刷新DOM缓冲区，执行批量翻译
   */
  async function flushDomBuffer() {
    if (_domBuffer.length === 0) return;

    const batch = [..._domBuffer];
    _domBuffer = [];
    _domBufferTimer = null;

    const texts = batch.map(b => b.text);
    const lang = batch[0].lang;

    try {
      const results = await TranslationEngine.translate(
        texts, lang, _settings,
        (partial) => {
          // 流式更新最后一条的翻译
          SubtitleDisplay.updateStreamingTranslation(partial.split('\n').pop());
        }
      );

      // 显示最后一条翻译结果（最新的字幕）
      const lastIdx = texts.length - 1;
      const lastText = texts[lastIdx];
      const lastTranslated = results[lastIdx];

      if (TranslationEngine.isTranslationFailed(lastTranslated)) {
        SubtitleDisplay.showSubtitle(lastText, null, 0, true);
      } else {
        SubtitleDisplay.showSubtitle(lastText, lastTranslated);
      }

    } catch (err) {
      logError('DOM批量翻译失败:', err);
      const lastText = texts[texts.length - 1];
      SubtitleDisplay.showSubtitle(lastText, null, 0, true);
    }
  }

  // ============ YouTube SPA导航处理 ============

  /**
   * 检查当前是否在观看页面
   * @returns {boolean}
   */
  function isWatchPage() {
    return window.location.pathname === '/watch' && window.location.search.includes('v=');
  }

  /**
   * 设置导航观察器（YouTube是SPA，页面切换不会完全刷新）
   */
  function setupNavigationObserver() {
    if (_navigationObserver) return;

    // 监听YouTube的yt-navigate-finish事件
    document.addEventListener('yt-navigate-finish', async () => {
      logInfo('检测到YouTube页面导航');
      if (isWatchPage()) {
        // 给页面一点时间加载
        setTimeout(() => startOnWatchPage(), 1500);
      } else {
        // 离开了观看页面
        cleanup();
      }
    });

    // 备用：监听URL变化
    let lastUrl = location.href;
    _navigationObserver = new MutationObserver(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        logInfo('检测到URL变化:', lastUrl);
        if (isWatchPage()) {
          setTimeout(() => startOnWatchPage(), 1500);
        } else {
          cleanup();
        }
      }
    });

    _navigationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  // ============ 消息监听（与popup通信） ============

  function setupMessageListener() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      switch (message.type) {
        case 'GET_STATS':
          sendResponse(SubtitleStats.getSnapshot());
          break;

        case 'UPDATE_SETTINGS':
          handleSettingsUpdate(message.settings);
          sendResponse({ success: true });
          break;

        case 'TOGGLE_TRANSLATION':
          _settings.translationEnabled = message.enabled;
          if (message.enabled) {
            SubtitleDisplay.hideYoutubeNativeCaption();
            // 重新启动
            startOnWatchPage();
          } else {
            SubtitleDisplay.showYoutubeNativeCaption();
            SubtitleDisplay.clearDisplay();
          }
          sendResponse({ success: true });
          break;

        case 'PING':
          sendResponse({ active: _isActive, videoId: _currentVideoId });
          break;
      }
      return true; // 保持消息通道开放
    });
  }

  /**
   * 处理设置更新
   * @param {Object} newSettings
   */
  function handleSettingsUpdate(newSettings) {
    Object.assign(_settings, newSettings);
    SubtitleDisplay.updateSettings({
      displayMode: _settings.displayMode,
      fontSize: _settings.fontSize,
      bgOpacity: _settings.bgOpacity,
    });
    logInfo('设置已更新');
  }

  // ============ 清理和重置 ============

  /**
   * 为新视频重置状态
   */
  function resetForNewVideo() {
    logInfo('重置状态（新视频）');

    // 清除计时器
    if (_timeUpdateHandler) {
      const video = document.querySelector('video');
      if (video) video.removeEventListener('timeupdate', _timeUpdateHandler);
      _timeUpdateHandler = null;
    }
    if (_prefetchTimer) {
      clearTimeout(_prefetchTimer);
      _prefetchTimer = null;
    }
    if (_domBufferTimer) {
      clearTimeout(_domBufferTimer);
      _domBufferTimer = null;
    }

    // 重置各模块
    SubtitleCapture.cleanup();
    TranslationEngine.reset();
    LanguageDetector.reset();
    SubtitleDisplay.clearDisplay();
    SubtitleStats.reset();

    // 重置状态
    _processedSubtitles = null;
    _lastDisplayedIndex = -1;
    _domBuffer = [];
    _lastDomText = '';
    _isActive = false;
  }

  /**
   * 完全清理（离开观看页面）
   */
  function cleanup() {
    resetForNewVideo();
    SubtitleDisplay.destroy();
    _currentVideoId = null;
  }

  // ============ 启动 ============
  // 等待DOM加载完成后初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    // 延迟一下，确保YouTube的JS已执行
    setTimeout(initialize, 1000);
  }
})();
