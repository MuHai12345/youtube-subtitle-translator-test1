/**
 * subtitle-display.js - 字幕显示系统
 * 管理双语字幕的渲染、动画、显示时长和视频控制联动
 */

const SubtitleDisplay = (() => {
  // ============ DOM元素引用 ============
  let _container = null;        // 字幕容器
  let _originalLine = null;     // 原文行
  let _translatedLine = null;   // 译文行
  let _statusBadge = null;      // 状态标记（翻译失败等）
  
  // ============ 显示状态 ============
  let _currentOriginal = '';    // 当前显示的原文
  let _currentTranslated = '';  // 当前显示的译文
  let _displayMode = 'bilingual';  // 显示模式
  let _fontSize = 18;
  let _bgOpacity = 0.7;
  let _isYoutubeNativeHidden = false;
  
  // ============ 字幕计时器 ============
  let _displayTimer = null;     // 字幕显示时长计时器
  let _fadeTimer = null;        // 淡入淡出计时器
  let _showGeneration = 0;      // 显示代数：每次showSubtitle递增，防止旧回调覆盖新内容

  /**
   * 初始化字幕显示系统
   * @param {Object} settings - 用户设置
   */
  function init(settings) {
    _displayMode = settings.displayMode || 'bilingual';
    _fontSize = settings.fontSize || 18;
    _bgOpacity = settings.bgOpacity || 0.7;

    // 等待播放器容器就绪
    waitForPlayer(() => {
      createContainer();
      hideYoutubeNativeCaption();
      setupFullscreenListener();
      setupVideoControlListeners();
    });
  }

  /**
   * 等待YouTube播放器容器加载完成
   * @param {Function} callback
   */
  function waitForPlayer(callback) {
    const check = () => {
      const player = document.querySelector('#movie_player');
      if (player) {
        callback();
      } else {
        setTimeout(check, 500);
      }
    };
    check();
  }

  /**
   * 创建字幕显示容器
   */
  function createContainer() {
    // 如果已存在，先移除
    const existing = document.getElementById('yt-trans-subtitle-container');
    if (existing) existing.remove();

    const player = document.querySelector('#movie_player');
    if (!player) {
      logWarn('未找到播放器容器');
      return;
    }

    // 创建容器
    _container = document.createElement('div');
    _container.id = 'yt-trans-subtitle-container';
    _container.className = 'yt-trans-container';

    // 原文行
    _originalLine = document.createElement('div');
    _originalLine.className = 'yt-trans-original';

    // 译文行
    _translatedLine = document.createElement('div');
    _translatedLine.className = 'yt-trans-translated';

    // 状态标记
    _statusBadge = document.createElement('span');
    _statusBadge.className = 'yt-trans-status';

    _container.appendChild(_originalLine);
    _container.appendChild(_translatedLine);
    _container.appendChild(_statusBadge);

    player.appendChild(_container);

    // 应用初始样式
    updateStyles();

    logInfo('字幕显示容器已创建');
  }

  /**
   * 更新样式（响应设置变更）
   */
  function updateStyles() {
    if (!_translatedLine || !_originalLine) return;

    // 译文样式
    _translatedLine.style.fontSize = `${_fontSize}px`;
    _translatedLine.style.backgroundColor = `rgba(0, 0, 0, ${_bgOpacity})`;

    // 原文样式（比译文小2px）
    _originalLine.style.fontSize = `${_fontSize - 2}px`;

    // 根据显示模式调整可见性
    updateDisplayMode();
  }

  /**
   * 根据显示模式更新行的可见性
   */
  function updateDisplayMode() {
    if (!_originalLine || !_translatedLine) return;

    switch (_displayMode) {
      case 'bilingual':
        _originalLine.style.display = 'block';
        _translatedLine.style.display = 'block';
        break;
      case 'translationOnly':
        _originalLine.style.display = 'none';
        _translatedLine.style.display = 'block';
        break;
      case 'originalOnly':
        _originalLine.style.display = 'block';
        _translatedLine.style.display = 'none';
        break;
    }
  }

  /**
   * 隐藏YouTube原生字幕
   */
  function hideYoutubeNativeCaption() {
    if (_isYoutubeNativeHidden) return;

    const style = document.createElement('style');
    style.id = 'yt-trans-hide-native';
    style.textContent = `
      .ytp-caption-segment {
        opacity: 0 !important;
      }
      .caption-window {
        opacity: 0 !important;
      }
      .ytp-caption-window-container .ytp-caption-window-bottom {
        opacity: 0 !important;
      }
    `;
    document.head.appendChild(style);
    _isYoutubeNativeHidden = true;
    logInfo('已隐藏YouTube原生字幕');
  }

  /**
   * 恢复YouTube原生字幕显示
   */
  function showYoutubeNativeCaption() {
    const style = document.getElementById('yt-trans-hide-native');
    if (style) style.remove();
    _isYoutubeNativeHidden = false;
    logInfo('已恢复YouTube原生字幕');
  }

  /**
   * 监听全屏切换，动态调整字幕容器
   */
  function setupFullscreenListener() {
    document.addEventListener('fullscreenchange', () => {
      // 全屏变化后稍等一下，让播放器先完成布局
      setTimeout(() => {
        if (_container) {
          // 容器使用相对定位，不需要手动调整坐标
          // 但可能需要重新挂载到正确的父元素
          const player = document.querySelector('#movie_player');
          if (player && _container.parentNode !== player) {
            player.appendChild(_container);
          }
        }
      }, 200);
    });
  }

  /**
   * 监听视频控制事件（暂停、跳转、变速）
   */
  function setupVideoControlListeners() {
    const video = document.querySelector('video');
    if (!video) {
      // 延迟重试
      setTimeout(setupVideoControlListeners, 1000);
      return;
    }

    // 暂停：冻结当前字幕
    video.addEventListener('pause', () => {
      if (_displayTimer) {
        clearTimeout(_displayTimer);
        _displayTimer = null;
      }
    });

    // 播放恢复：不需要特殊处理，新字幕会自然触发

    // 跳转（seeking）：清空字幕，等待新位置的字幕
    video.addEventListener('seeking', () => {
      clearDisplay();
    });

    // 播放速度变化：字幕显示时长需要同步缩放
    video.addEventListener('ratechange', () => {
      logInfo(`播放速度变化: ${video.playbackRate}x`);
    });
  }

  /**
   * 显示字幕（带淡入淡出动画）
   * 修复重复堆叠：每次调用先彻底清除旧内容，再显示新字幕
   * 使用代数计数器确保异步回调不会覆盖更新的字幕
   * @param {string} original - 原文
   * @param {string} translated - 译文（null表示翻译失败）
   * @param {number} [duration] - 显示时长（毫秒），0表示不自动消失
   * @param {boolean} [isFailed] - 是否翻译失败
   * @param {boolean} [isUnsupported] - 是否不支持的语种
   */
  function showSubtitle(original, translated, duration = 0, isFailed = false, isUnsupported = false) {
    if (!_container || !_originalLine || !_translatedLine) {
      createContainer();
      if (!_container) return;
    }

    // 去重：如果原文和译文都没变化，不执行任何操作
    if (original === _currentOriginal && translated === _currentTranslated) return;

    // 递增代数，使旧的setTimeout回调失效
    _showGeneration++;
    const thisGeneration = _showGeneration;

    // 彻底清除所有旧的计时器
    if (_displayTimer) {
      clearTimeout(_displayTimer);
      _displayTimer = null;
    }
    if (_fadeTimer) {
      clearTimeout(_fadeTimer);
      _fadeTimer = null;
    }

    // 立即更新内部状态
    _currentOriginal = original;
    _currentTranslated = translated;

    // 先淡出（快速）
    _container.classList.add('yt-trans-fade-out');
    _container.classList.remove('yt-trans-fade-in');

    // 150ms后更新DOM内容并淡入
    _fadeTimer = setTimeout(() => {
      // 代数检查：如果在等待期间又有新的showSubtitle调用，放弃本次更新
      if (thisGeneration !== _showGeneration) return;

      // 清空旧内容后再写入新内容（防止堆叠）
      _originalLine.textContent = '';
      _translatedLine.textContent = '';
      _statusBadge.textContent = '';
      _statusBadge.style.display = 'none';

      // 设置原文
      _originalLine.textContent = original || '';

      // 设置译文
      if (isFailed) {
        _translatedLine.textContent = original || '';
        _statusBadge.textContent = '[翻译失败]';
        _statusBadge.style.display = 'inline';
      } else if (isUnsupported) {
        _translatedLine.textContent = original || '';
        _statusBadge.textContent = '[不支持的语种]';
        _statusBadge.style.display = 'inline';
      } else {
        _translatedLine.textContent = translated || '';
      }

      updateDisplayMode();

      // 淡入
      _container.classList.remove('yt-trans-fade-out');
      _container.classList.add('yt-trans-fade-in');

      // 设置自动消失
      if (duration > 0) {
        const video = document.querySelector('video');
        const rate = video ? video.playbackRate : 1;
        const adjustedDuration = duration / rate; // 根据播放速度缩放

        _displayTimer = setTimeout(() => {
          // 代数检查：确保不会误清除更新的字幕
          if (thisGeneration !== _showGeneration) return;
          fadeOut();
        }, adjustedDuration);
      }
    }, 150);
  }

  /**
   * 更新正在流式翻译中的译文（不触发动画）
   * @param {string} partialTranslation - 部分译文
   */
  function updateStreamingTranslation(partialTranslation) {
    if (_translatedLine) {
      _translatedLine.textContent = partialTranslation;
    }
  }

  /**
   * 淡出字幕
   */
  function fadeOut() {
    if (_container) {
      _container.classList.add('yt-trans-fade-out');
      _container.classList.remove('yt-trans-fade-in');
    }
  }

  /**
   * 清空显示
   */
  function clearDisplay() {
    // 递增代数，使所有旧的异步回调失效
    _showGeneration++;
    if (_displayTimer) {
      clearTimeout(_displayTimer);
      _displayTimer = null;
    }
    if (_fadeTimer) {
      clearTimeout(_fadeTimer);
      _fadeTimer = null;
    }
    _currentOriginal = '';
    _currentTranslated = '';
    if (_originalLine) _originalLine.textContent = '';
    if (_translatedLine) _translatedLine.textContent = '';
    if (_statusBadge) {
      _statusBadge.textContent = '';
      _statusBadge.style.display = 'none';
    }
    if (_container) {
      _container.classList.remove('yt-trans-fade-in');
      _container.classList.add('yt-trans-fade-out');
    }
  }

  /**
   * 计算中文字幕的合理显示时长
   * @param {string} text - 中文译文
   * @param {number} originalDurationMs - 原文显示时长（毫秒）
   * @param {number} nextStartMs - 下一条字幕开始时间（毫秒），0表示没有下一条
   * @param {number} currentStartMs - 当前字幕开始时间（毫秒）
   * @returns {number} 显示时长（毫秒）
   */
  function calculateDisplayDuration(text, originalDurationMs, nextStartMs = 0, currentStartMs = 0) {
    if (!text) return originalDurationMs;

    // 中文每字约120ms阅读时间
    const readingTime = text.length * 120;

    // 基准时长：取阅读时间和原文时长的较大值
    let duration = Math.max(readingTime, originalDurationMs);

    // 最短1.5秒
    duration = Math.max(duration, 1500);

    // 最长不超过原文的1.5倍
    duration = Math.min(duration, originalDurationMs * 1.5);

    // 如果有下一条字幕，确保不重叠
    if (nextStartMs > 0 && currentStartMs > 0) {
      const maxDuration = nextStartMs - currentStartMs;
      if (duration > maxDuration) {
        duration = maxDuration;
      }
    }

    return Math.round(duration);
  }

  /**
   * 更新设置
   * @param {Object} settings
   */
  function updateSettings(settings) {
    if (settings.displayMode !== undefined) _displayMode = settings.displayMode;
    if (settings.fontSize !== undefined) _fontSize = settings.fontSize;
    if (settings.bgOpacity !== undefined) _bgOpacity = settings.bgOpacity;
    updateStyles();
  }

  /**
   * 销毁显示系统
   */
  function destroy() {
    clearDisplay();
    showYoutubeNativeCaption();
    if (_container && _container.parentNode) {
      _container.parentNode.removeChild(_container);
    }
    _container = null;
    _originalLine = null;
    _translatedLine = null;
    _statusBadge = null;
  }

  /**
   * 检查容器是否存在
   * @returns {boolean}
   */
  function isReady() {
    return _container !== null && _container.parentNode !== null;
  }

  return {
    init,
    showSubtitle,
    updateStreamingTranslation,
    clearDisplay,
    fadeOut,
    calculateDisplayDuration,
    updateSettings,
    destroy,
    isReady,
    hideYoutubeNativeCaption,
    showYoutubeNativeCaption,
  };
})();
