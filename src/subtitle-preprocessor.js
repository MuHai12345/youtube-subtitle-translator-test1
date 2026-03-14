/**
 * subtitle-preprocessor.js - 字幕预处理模块
 * 负责断句修复（合并/拆分）和批量组装
 */

const SubtitlePreprocessor = (() => {
  // 句末标点正则（英语、日语、韩语、中文常用句末标点）
  const SENTENCE_END_PATTERN = /[.!?。！？…‥．、；;:\n]$/;
  
  // 时间间隔阈值（ms）：相邻字幕间隔小于此值视为同一句
  const MERGE_GAP_THRESHOLD = 500;
  
  // 批量翻译时每批最大条数
  const BATCH_SIZE_MIN = 2;
  const BATCH_SIZE_MAX = 4;

  /**
   * 对TimedText字幕数组进行断句修复
   * 将被YouTube切断的句子合并，将黏在一起的多句拆开
   * @param {Array} subtitles - [{text, startTime, duration, startTimeMs, durationMs}, ...]
   * @returns {Array} 处理后的字幕数组
   */
  function fixSentenceBoundaries(subtitles) {
    if (!subtitles || subtitles.length === 0) return [];

    const result = [];
    let buffer = null; // 缓冲区：等待合并的字幕

    for (let i = 0; i < subtitles.length; i++) {
      const current = subtitles[i];

      if (!buffer) {
        buffer = { ...current };
        continue;
      }

      // 计算两条字幕之间的间隔
      const bufferEndMs = buffer.startTimeMs + buffer.durationMs;
      const gapMs = current.startTimeMs - bufferEndMs;

      // 判断是否应该合并
      const shouldMerge = (
        gapMs < MERGE_GAP_THRESHOLD &&         // 间隔小于阈值
        !SENTENCE_END_PATTERN.test(buffer.text) // 缓冲区文本不以句末标点结尾
      );

      if (shouldMerge) {
        // 合并：将当前字幕的文本追加到缓冲区
        buffer.text = buffer.text + ' ' + current.text;
        buffer.duration = (current.startTime + current.duration) - buffer.startTime;
        buffer.durationMs = (current.startTimeMs + current.durationMs) - buffer.startTimeMs;
      } else {
        // 不合并：输出缓冲区，开始新的缓冲
        result.push(buffer);
        buffer = { ...current };
      }
    }

    // 输出最后的缓冲区
    if (buffer) {
      result.push(buffer);
    }

    // 第二步：对过长的合并结果进行拆分（如果包含多个完整句子）
    const finalResult = [];
    for (const sub of result) {
      const splits = splitMultipleSentences(sub);
      finalResult.push(...splits);
    }

    return finalResult;
  }

  /**
   * 将包含多个完整句子的字幕文本拆分
   * @param {Object} subtitle - 单条字幕对象
   * @returns {Array} 拆分后的字幕数组
   */
  function splitMultipleSentences(subtitle) {
    const text = subtitle.text;
    
    // 按句末标点拆分（保留标点）
    const sentencePattern = /([^.!?。！？]+[.!?。！？]+)/g;
    const sentences = [];
    let match;
    let lastIndex = 0;

    while ((match = sentencePattern.exec(text)) !== null) {
      sentences.push(match[1].trim());
      lastIndex = sentencePattern.lastIndex;
    }

    // 剩余未匹配的文本
    const remainder = text.substring(lastIndex).trim();
    if (remainder) {
      sentences.push(remainder);
    }

    // 如果只有一句或空，返回原字幕
    if (sentences.length <= 1) {
      return [subtitle];
    }

    // 将时间按文本长度比例分配给各句
    const totalChars = sentences.reduce((sum, s) => sum + s.length, 0);
    const result = [];
    let currentStartMs = subtitle.startTimeMs;

    for (let i = 0; i < sentences.length; i++) {
      const ratio = sentences[i].length / totalChars;
      const durationMs = Math.round(subtitle.durationMs * ratio);
      result.push({
        text: sentences[i],
        startTime: currentStartMs / 1000,
        duration: durationMs / 1000,
        startTimeMs: currentStartMs,
        durationMs: durationMs,
      });
      currentStartMs += durationMs;
    }

    return result;
  }

  /**
   * 将字幕列表分成适合翻译的批次
   * 每批2-4条，尽量按句子边界分批
   * @param {Array} subtitles - 字幕数组
   * @returns {Array<Array>} 分批后的二维数组
   */
  function createBatches(subtitles) {
    if (!subtitles || subtitles.length === 0) return [];

    const batches = [];
    let currentBatch = [];

    for (const sub of subtitles) {
      currentBatch.push(sub);

      // 达到最大批量大小，或遇到句末标点，输出当前批
      if (currentBatch.length >= BATCH_SIZE_MAX ||
        (currentBatch.length >= BATCH_SIZE_MIN && SENTENCE_END_PATTERN.test(sub.text))) {
        batches.push([...currentBatch]);
        currentBatch = [];
      }
    }

    // 剩余字幕
    if (currentBatch.length > 0) {
      batches.push(currentBatch);
    }

    return batches;
  }

  /**
   * 简单的DOM文本断句修复
   * 用于DOM捕获模式，对单条文本进行清理
   * @param {string} text - 捕获到的字幕文本
   * @returns {string} 清理后的文本
   */
  function cleanDomText(text) {
    if (!text) return '';
    // 去除多余空格，规范化换行
    return text
      .replace(/\s+/g, ' ')
      .replace(/\n\s*\n/g, '\n')
      .trim();
  }

  return {
    fixSentenceBoundaries,
    createBatches,
    cleanDomText,
    BATCH_SIZE_MAX,
  };
})();
