/**
 * subtitle-capture.js - 字幕捕获模块
 * 两种捕获方式：
 * 1. TimedText：解析YouTube字幕轨道数据，获取完整时间轴
 * 2. DOM Observer：通过MutationObserver实时监听字幕容器变化
 */

const SubtitleCapture = (() => {
  // 捕获模式
  const MODE = {
    TIMED_TEXT: 'timedtext',
    DOM: 'dom',
  };

  let _mode = null;
  let _timedTextData = null;      // 完整的字幕时间轴数据
  let _domObserver = null;        // MutationObserver实例
  let _lastCapturedText = '';     // 上一次捕获的文本（去重用）
  let _onSubtitleCallback = null; // 字幕回调函数
  let _currentVideoId = null;
  let _captionCheckInterval = null;

  /**
   * 初始化字幕捕获
   * @param {Function} onSubtitle - 新字幕的回调函数 (text, timestamp) => void
   */
  async function init(onSubtitle) {
    _onSubtitleCallback = onSubtitle;
    const videoId = getVideoId();
    
    if (videoId === _currentVideoId && _mode) {
      logInfo('字幕捕获已初始化，跳过重复初始化');
      return;
    }
    
    _currentVideoId = videoId;
    cleanup();

    // 尝试获取TimedText数据
    logInfo('尝试获取TimedText字幕数据...');
    _timedTextData = await fetchTimedText(videoId);

    if (_timedTextData && _timedTextData.length > 0) {
      _mode = MODE.TIMED_TEXT;
      logInfo(`TimedText获取成功，共${_timedTextData.length}条字幕`);
    } else {
      _mode = MODE.DOM;
      logInfo('TimedText获取失败，回退到DOM捕获模式');
      startDomObserver();
    }
  }

  /**
   * 从YouTube页面获取TimedText字幕数据
   * 尝试多种方式：页面内嵌数据 > API请求
   * @param {string} videoId
   * @returns {Array|null} 字幕数组 [{text, startTime, duration}, ...]
   */
  async function fetchTimedText(videoId) {
    try {
      // 方式1：从页面的ytInitialPlayerResponse中提取字幕轨道URL
      const captionTrackUrl = extractCaptionTrackUrl();
      if (captionTrackUrl) {
        logInfo('找到字幕轨道URL:', captionTrackUrl);
        const data = await fetchAndParseCaptionTrack(captionTrackUrl);
        if (data && data.length > 0) return data;
      }

      // 方式2：通过YouTube innertube API获取
      const innertubeData = await fetchViaInnertube(videoId);
      if (innertubeData && innertubeData.length > 0) return innertubeData;

    } catch (err) {
      logWarn('获取TimedText失败:', err.message);
    }
    return null;
  }

  /**
   * 从页面脚本中提取字幕轨道URL
   * @returns {string|null}
   */
  function extractCaptionTrackUrl() {
    try {
      // 尝试从ytInitialPlayerResponse获取
      const scripts = document.querySelectorAll('script');
      for (const script of scripts) {
        const text = script.textContent;
        if (text.includes('captionTracks')) {
          // 匹配captionTracks数组
          const match = text.match(/"captionTracks":\s*(\[[\s\S]*?\])/);
          if (match) {
            const tracks = JSON.parse(match[1]);
            // 优先选择非自动生成的字幕，其次自动生成
            const manual = tracks.find(t => t.kind !== 'asr');
            const auto = tracks.find(t => t.kind === 'asr');
            const selected = manual || auto;
            if (selected && selected.baseUrl) {
              // 添加fmt=json3参数获取JSON格式
              let url = selected.baseUrl;
              if (!url.includes('fmt=')) {
                url += (url.includes('?') ? '&' : '?') + 'fmt=json3';
              }
              return url;
            }
          }
        }
      }

      // 尝试从window对象直接获取
      if (window.ytInitialPlayerResponse) {
        const captions = window.ytInitialPlayerResponse?.captions
          ?.playerCaptionsTracklistRenderer?.captionTracks;
        if (captions && captions.length > 0) {
          let url = captions[0].baseUrl;
          if (!url.includes('fmt=')) {
            url += (url.includes('?') ? '&' : '?') + 'fmt=json3';
          }
          return url;
        }
      }
    } catch (err) {
      logWarn('提取字幕轨道URL失败:', err.message);
    }
    return null;
  }

  /**
   * 获取并解析字幕轨道数据（json3格式）
   * @param {string} url - 字幕轨道URL
   * @returns {Array}
   */
  async function fetchAndParseCaptionTrack(url) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();

      if (data.events) {
        return data.events
          .filter(e => e.segs && e.segs.length > 0)
          .map(e => ({
            text: e.segs.map(s => s.utf8).join('').trim(),
            startTime: (e.tStartMs || 0) / 1000,   // 转为秒
            duration: (e.dDurationMs || 0) / 1000,  // 转为秒
            startTimeMs: e.tStartMs || 0,
            durationMs: e.dDurationMs || 0,
          }))
          .filter(e => e.text.length > 0);
      }
    } catch (err) {
      logWarn('解析字幕轨道数据失败:', err.message);
    }
    return [];
  }

  /**
   * 通过YouTube innertube机制获取字幕
   * @param {string} videoId
   * @returns {Array}
   */
  async function fetchViaInnertube(videoId) {
    try {
      // 从页面提取必要参数
      const ytcfg = extractYtcfg();
      if (!ytcfg) return [];

      const response = await fetch(
        `https://www.youtube.com/youtubei/v1/player?key=${ytcfg.apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId: videoId,
            context: {
              client: {
                clientName: 'WEB',
                clientVersion: ytcfg.clientVersion || '2.20240101.00.00',
              },
            },
          }),
        }
      );

      if (!response.ok) return [];
      const data = await response.json();
      const captions = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

      if (captions && captions.length > 0) {
        let url = captions[0].baseUrl;
        if (!url.includes('fmt=')) {
          url += (url.includes('?') ? '&' : '?') + 'fmt=json3';
        }
        return await fetchAndParseCaptionTrack(url);
      }
    } catch (err) {
      logWarn('Innertube方式获取失败:', err.message);
    }
    return [];
  }

  /**
   * 从页面中提取YouTube配置信息
   * @returns {Object|null}
   */
  function extractYtcfg() {
    try {
      const scripts = document.querySelectorAll('script');
      for (const script of scripts) {
        const text = script.textContent;
        const apiKeyMatch = text.match(/"INNERTUBE_API_KEY":\s*"([^"]+)"/);
        const versionMatch = text.match(/"INNERTUBE_CLIENT_VERSION":\s*"([^"]+)"/);
        if (apiKeyMatch) {
          return {
            apiKey: apiKeyMatch[1],
            clientVersion: versionMatch ? versionMatch[1] : '2.20240101.00.00',
          };
        }
      }
    } catch (err) {
      // 忽略
    }
    return null;
  }

  // ============ DOM观察模式 ============

  /**
   * 启动DOM观察器，监听字幕容器变化
   */
  function startDomObserver() {
    // 先尝试直接找到字幕容器
    const tryObserve = () => {
      const captionContainer = document.querySelector(
        '.ytp-caption-window-container, .caption-window'
      );

      if (captionContainer) {
        logInfo('找到字幕容器，开始DOM监听');
        observeCaptionContainer(captionContainer);
        return true;
      }
      return false;
    };

    if (tryObserve()) return;

    // 如果字幕容器还不存在，监听整个播放器区域等待它出现
    logInfo('字幕容器未找到，等待字幕出现...');
    const playerContainer = document.querySelector('#movie_player, #player');

    if (playerContainer) {
      const waitObserver = new MutationObserver(() => {
        if (tryObserve()) {
          waitObserver.disconnect();
          if (_captionCheckInterval) {
            clearInterval(_captionCheckInterval);
            _captionCheckInterval = null;
          }
        }
      });
      waitObserver.observe(playerContainer, { childList: true, subtree: true });
      
      // 同时设置轮询检查（备用方案）
      _captionCheckInterval = setInterval(() => {
        if (tryObserve()) {
          waitObserver.disconnect();
          clearInterval(_captionCheckInterval);
          _captionCheckInterval = null;
        }
      }, 2000);
    }
  }

  /**
   * 对字幕容器设置MutationObserver
   * 增强去重：使用防抖避免同一字幕的多次DOM突变触发重复回调
   * @param {Element} container - 字幕容器DOM元素
   */
  function observeCaptionContainer(container) {
    if (_domObserver) _domObserver.disconnect();

    // 防抖定时器，合并快速连续的DOM突变
    let _mutationDebounceTimer = null;

    _domObserver = new MutationObserver((mutations) => {
      // 用防抖合并短时间内的连续突变（YouTube渲染字幕时常触发多次）
      if (_mutationDebounceTimer) clearTimeout(_mutationDebounceTimer);
      _mutationDebounceTimer = setTimeout(() => {
        _mutationDebounceTimer = null;

        // 从字幕容器中提取当前显示的文本
        const segments = container.querySelectorAll(
          '.ytp-caption-segment, .captions-text span, .ytp-caption-window-container span'
        );
        
        let fullText = '';
        if (segments.length > 0) {
          fullText = Array.from(segments).map(s => s.textContent).join(' ').trim();
        } else {
          // 备用：直接取容器文本
          fullText = container.textContent.trim();
        }

        // 去重：如果和上次捕获的文本相同，跳过
        if (fullText && fullText !== _lastCapturedText) {
          _lastCapturedText = fullText;
          const video = document.querySelector('video');
          const currentTime = video ? video.currentTime : 0;
          
          logInfo(`[DOM捕获] ${fullText.substring(0, 50)}... @${currentTime.toFixed(1)}s`);
          
          if (_onSubtitleCallback) {
            _onSubtitleCallback(fullText, currentTime);
          }
        }
      }, 100); // 100ms防抖，合并同一字幕的多次DOM更新
    });

    _domObserver.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  // ============ TimedText模式播放控制 ============

  /**
   * 根据当前播放时间获取应显示的字幕（TimedText模式）
   * @param {number} currentTime - 当前播放时间（秒）
   * @returns {Object|null} {text, startTime, duration, index}
   */
  function getSubtitleAtTime(currentTime) {
    if (!_timedTextData || _timedTextData.length === 0) return null;

    for (let i = 0; i < _timedTextData.length; i++) {
      const sub = _timedTextData[i];
      const endTime = sub.startTime + sub.duration;
      if (currentTime >= sub.startTime && currentTime < endTime) {
        return { ...sub, index: i };
      }
    }
    return null;
  }

  /**
   * 获取指定时间点之后的N条字幕（用于预缓冲翻译）
   * @param {number} currentTime - 当前播放时间
   * @param {number} count - 获取条数
   * @returns {Array}
   */
  function getUpcomingSubtitles(currentTime, count = 8) {
    if (!_timedTextData) return [];

    const result = [];
    for (let i = 0; i < _timedTextData.length && result.length < count; i++) {
      if (_timedTextData[i].startTime > currentTime) {
        result.push({ ..._timedTextData[i], index: i });
      }
    }
    return result;
  }

  /**
   * 获取完整的TimedText数据
   * @returns {Array|null}
   */
  function getTimedTextData() {
    return _timedTextData;
  }

  /**
   * 获取当前捕获模式
   * @returns {string}
   */
  function getMode() {
    return _mode;
  }

  /**
   * 清理资源
   */
  function cleanup() {
    if (_domObserver) {
      _domObserver.disconnect();
      _domObserver = null;
    }
    if (_captionCheckInterval) {
      clearInterval(_captionCheckInterval);
      _captionCheckInterval = null;
    }
    _lastCapturedText = '';
    _timedTextData = null;
    _mode = null;
  }

  return {
    init,
    getMode,
    getSubtitleAtTime,
    getUpcomingSubtitles,
    getTimedTextData,
    cleanup,
    MODE,
  };
})();
