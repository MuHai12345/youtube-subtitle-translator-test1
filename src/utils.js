/**
 * utils.js - 通用工具函数
 * 提供哈希计算、防抖、节流、存储访问等基础能力
 */

// ============ 哈希计算 ============
/**
 * 计算字符串的简单哈希值，用于缓存键
 * @param {string} str - 输入字符串
 * @returns {string} 哈希字符串
 */
function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // 转为32位整数
  }
  return Math.abs(hash).toString(36);
}

// ============ 防抖与节流 ============
/**
 * 防抖函数
 * @param {Function} fn - 目标函数
 * @param {number} delay - 延迟毫秒数
 * @returns {Function}
 */
function debounce(fn, delay) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

/**
 * 节流函数
 * @param {Function} fn - 目标函数
 * @param {number} interval - 间隔毫秒数
 * @returns {Function}
 */
function throttle(fn, interval) {
  let lastTime = 0;
  return function (...args) {
    const now = Date.now();
    if (now - lastTime >= interval) {
      lastTime = now;
      return fn.apply(this, args);
    }
  };
}

// ============ 存储访问封装 ============
/**
 * 从chrome.storage.sync读取设置
 * @param {string[]} keys - 要读取的键
 * @returns {Promise<Object>}
 */
function getSettings(keys) {
  return new Promise((resolve) => {
    chrome.storage.sync.get(keys, (result) => {
      resolve(result);
    });
  });
}

/**
 * 保存设置到chrome.storage.sync
 * @param {Object} data - 要保存的数据
 * @returns {Promise<void>}
 */
function saveSettings(data) {
  return new Promise((resolve) => {
    chrome.storage.sync.set(data, () => {
      resolve();
    });
  });
}

/**
 * 获取完整的用户设置（带默认值）
 * @returns {Promise<Object>}
 */
async function getFullSettings() {
  const defaults = {
    apiKey: '',
    apiUrl: 'https://api.deepseek.com/v1/chat/completions',
    modelName: 'deepseek-chat',
    displayMode: 'bilingual',  // bilingual | translationOnly | originalOnly
    translationEnabled: true,
    fontSize: 18,
    bgOpacity: 0.7,
    glossary: '',
  };
  const stored = await getSettings(Object.keys(defaults));
  return { ...defaults, ...stored };
}

// ============ 日志工具 ============
const LOG_PREFIX = '[YT字幕翻译]';

function logInfo(...args) {
  console.log(LOG_PREFIX, ...args);
}

function logWarn(...args) {
  console.warn(LOG_PREFIX, ...args);
}

function logError(...args) {
  console.error(LOG_PREFIX, ...args);
}

// ============ 统计计数器 ============
/**
 * 全局统计对象，用于popup状态显示
 */
const SubtitleStats = {
  detectedLanguage: '',
  cacheHits: 0,
  apiCalls: 0,
  translationFailures: 0,
  consecutiveFailures: 0,

  reset() {
    this.detectedLanguage = '';
    this.cacheHits = 0;
    this.apiCalls = 0;
    this.translationFailures = 0;
    this.consecutiveFailures = 0;
  },

  /** 获取统计快照 */
  getSnapshot() {
    return {
      detectedLanguage: this.detectedLanguage,
      cacheHits: this.cacheHits,
      apiCalls: this.apiCalls,
      translationFailures: this.translationFailures,
    };
  }
};

// ============ 视频ID提取 ============
/**
 * 从当前URL中提取YouTube视频ID
 * @returns {string|null}
 */
function getVideoId() {
  const urlParams = new URLSearchParams(window.location.search);
  return urlParams.get('v');
}

// ============ 并发控制器 ============
/**
 * 简单的并发控制器，限制同时进行的异步操作数量
 */
class ConcurrencyLimiter {
  constructor(maxConcurrent = 2) {
    this.maxConcurrent = maxConcurrent;
    this.running = 0;
    this.queue = [];
  }

  async run(fn) {
    if (this.running >= this.maxConcurrent) {
      await new Promise(resolve => this.queue.push(resolve));
    }
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      if (this.queue.length > 0) {
        const next = this.queue.shift();
        next();
      }
    }
  }
}
