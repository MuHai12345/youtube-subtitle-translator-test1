/**
 * language-detector.js - 语种检测模块
 * 根据Unicode字符范围判断字幕语言，结果缓存以避免重复检测
 */

const LanguageDetector = (() => {
  // 当前视频的语种检测结果缓存
  let _cachedLanguage = null;
  let _detectionCount = 0;
  let _currentVideoId = null;
  // 检测次数阈值：前3条字幕确定语种
  const DETECTION_THRESHOLD = 3;

  // 各语种字符范围的正则
  const PATTERNS = {
    // 日语：平假名 + 片假名
    japanese: /[\u3040-\u309F\u30A0-\u30FF]/,
    // 韩语：韩文字母
    korean: /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/,
    // 中文：CJK统一汉字
    chinese: /[\u4E00-\u9FFF]/,
    // 拉丁字母（英语等）
    latin: /[a-zA-Z]/,
  };

  // 中文标点正则（用于纯中文判定）
  const CHINESE_PUNCTUATION = /[\u3000-\u303F\uFF00-\uFFEF\u2000-\u206F]/;

  /**
   * 统计文本中各类字符的数量占比
   * 注意：日语假名和CJK汉字是独立计数的（不互斥），
   * 因为日语文本中既有假名也有汉字
   * @param {string} text - 输入文本
   * @returns {Object} 各语种字符的计数
   */
  function analyzeCharacters(text) {
    const counts = {
      kana: 0,      // 平假名+片假名字符数（日语特有标志）
      korean: 0,    // 韩文字母数
      cjk: 0,       // CJK汉字数（中日共用）
      latin: 0,     // 拉丁字母数
      chinesePunctuation: 0, // 中文/全角标点数
      digit: 0,     // 数字
      total: 0,     // 非空白总字符数
    };

    for (const char of text) {
      if (/\s/.test(char)) continue; // 跳过空白字符
      counts.total++;
      // 假名检测（日语特有）——优先检测
      if (PATTERNS.japanese.test(char)) counts.kana++;
      // 韩文字母检测
      else if (PATTERNS.korean.test(char)) counts.korean++;
      // CJK汉字检测（中日共用）
      else if (PATTERNS.chinese.test(char)) counts.cjk++;
      // 拉丁字母
      else if (PATTERNS.latin.test(char)) counts.latin++;
      // 数字（半角+全角）
      else if (/[0-9\uFF10-\uFF19]/.test(char)) counts.digit++;
      // 中文/全角标点
      else if (CHINESE_PUNCTUATION.test(char)) counts.chinesePunctuation++;
    }

    return counts;
  }

  /**
   * 对单条文本进行语种判断
   * 优先级：日语（有假名）> 韩语（有韩文）> 中文（纯汉字+标点+数字）> 英语 > 未知
   * @param {string} text - 字幕文本
   * @returns {string} 语种代码: 'ja' | 'ko' | 'en' | 'zh' | 'unknown'
   */
  function detectSingle(text) {
    if (!text || text.trim().length === 0) return 'unknown';

    const counts = analyzeCharacters(text);
    if (counts.total === 0) return 'unknown';

    // 最高优先级：日语
    // 只要文本中包含任何平假名或片假名，无论是否包含汉字，一律判定为日语
    // 这解决了日语中大量使用汉字导致误判为中文的问题
    if (counts.kana > 0) return 'ja';

    // 次优先级：韩语
    // 包含韩文字母即判定为韩语
    if (counts.korean > 0) return 'ko';

    // 中文判定：文本全部由CJK汉字、中文标点和数字组成
    // 此时已排除了日语（无假名）和韩语（无韩文字母）
    // 只有CJK汉字存在且拉丁字母占比不超过10%时才判定为中文
    if (counts.cjk > 0 && counts.latin <= counts.total * 0.1) {
      return 'zh';
    }

    // 英语：拉丁字母存在即判定为英语（作为兜底）
    if (counts.latin > 0) return 'en';

    // 其他情况
    return 'unknown';
  }

  /**
   * 检测字幕语种（带缓存逻辑）
   * 同一视频只用前3条字幕确定语种
   * @param {string} text - 字幕文本
   * @returns {string} 语种代码
   */
  function detect(text) {
    const videoId = getVideoId();

    // 如果视频切换了，重置缓存
    if (videoId !== _currentVideoId) {
      _cachedLanguage = null;
      _detectionCount = 0;
      _currentVideoId = videoId;
    }

    // 如果已有缓存结果，直接返回
    if (_cachedLanguage !== null) {
      return _cachedLanguage;
    }

    // 检测当前文本
    const result = detectSingle(text);
    _detectionCount++;

    // 使用投票机制：记录每次检测结果
    if (!_voteMap) _voteMap = {};
    _voteMap[result] = (_voteMap[result] || 0) + 1;

    // 达到阈值后，取票数最多的语种作为最终结果
    if (_detectionCount >= DETECTION_THRESHOLD) {
      let maxVotes = 0;
      let winner = 'unknown';
      for (const [lang, votes] of Object.entries(_voteMap)) {
        if (votes > maxVotes) {
          maxVotes = votes;
          winner = lang;
        }
      }
      _cachedLanguage = winner;
      _voteMap = null;  // 清理投票映射
      logInfo(`语种检测完成: ${_cachedLanguage}（基于${DETECTION_THRESHOLD}条字幕投票）`);
      SubtitleStats.detectedLanguage = _cachedLanguage;
      return _cachedLanguage;
    }

    // 未达阈值时，返回当前次检测结果（临时使用）
    return result;
  }

  // 内部投票映射
  let _voteMap = {};

  /**
   * 判断该语种是否需要翻译
   * @param {string} lang - 语种代码
   * @returns {boolean}
   */
  function needsTranslation(lang) {
    return ['en', 'ja', 'ko'].includes(lang);
  }

  /**
   * 获取语种的中文显示名称
   * @param {string} lang - 语种代码
   * @returns {string}
   */
  function getLanguageName(lang) {
    const names = {
      'en': '英语',
      'ja': '日语',
      'ko': '韩语',
      'zh': '中文',
      'unknown': '未知',
    };
    return names[lang] || '未知';
  }

  /**
   * 重置检测状态（视频切换时调用）
   */
  function reset() {
    _cachedLanguage = null;
    _detectionCount = 0;
    _currentVideoId = null;
    _voteMap = {};
  }

  return {
    detect,
    detectSingle,
    needsTranslation,
    getLanguageName,
    reset,
  };
})();
