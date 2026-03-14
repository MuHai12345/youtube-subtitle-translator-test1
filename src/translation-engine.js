/**
 * translation-engine.js - 翻译引擎模块
 * 使用DeepSeek API进行流式翻译，管理上下文、缓存和并发
 */

const TranslationEngine = (() => {
  // ============ 翻译缓存 ============
  // key: 原文hash, value: 译文
  const _cache = new Map();
  
  // ============ 上下文历史 ============
  // 存储最近翻译的原文+译文对，用于上下文连贯
  const _contextHistory = []; // [{original, translated}]
  const MAX_CONTEXT = 5;
  
  // ============ 并发控制 ============
  const _limiter = new ConcurrencyLimiter(2);
  
  // ============ 连续失败计数 ============
  let _consecutiveFailures = 0;
  let _failureAlertShown = false;

  // ============ System Prompt 模板 ============
  const SYSTEM_PROMPTS = {
    'ja': '你是一个专业的日中字幕翻译器。请将以下日语视频字幕翻译为简体中文。要求：（1）译文自然流畅，符合中文口语表达习惯；（2）日语中的敬语、语气词需转化为自然的中文对应表达，不要生硬直译；（3）人名使用通用中文译法，前后保持一致；（4）保持语句简短，适合字幕阅读；（5）如果输入是多条字幕用换行分隔，输出也用换行分隔，严格保持一一对应；（6）只输出译文，不要任何解释或标注。',
    'ko': '你是一个专业的韩中字幕翻译器。请将以下韩语视频字幕翻译为简体中文。要求：（1）译文自然流畅，符合中文口语表达习惯；（2）韩语敬语体系需转化为自然的中文表达；（3）人名使用通用中文译法，前后保持一致；（4）保持语句简短，适合字幕阅读；（5）如果输入是多条字幕用换行分隔，输出也用换行分隔，严格保持一一对应；（6）只输出译文，不要任何解释或标注。',
    'en': '你是一个专业的英中字幕翻译器。请将以下英语视频字幕翻译为简体中文。要求：（1）译文自然流畅，符合中文口语表达习惯；（2）英语中的俚语、习语需意译而非直译；（3）人名和专有名词使用通用中文译法，前后保持一致；（4）保持语句简短，适合字幕阅读；（5）如果输入是多条字幕用换行分隔，输出也用换行分隔，严格保持一一对应；（6）只输出译文，不要任何解释或标注。',
  };

  /**
   * 构建system prompt（含术语表）
   * @param {string} sourceLang - 源语言代码
   * @param {string} glossary - 术语表文本
   * @returns {string}
   */
  function buildSystemPrompt(sourceLang, glossary) {
    let prompt = SYSTEM_PROMPTS[sourceLang] || SYSTEM_PROMPTS['en'];
    if (glossary && glossary.trim()) {
      prompt += '\n以下是指定术语对照表，翻译时必须严格按此翻译对应词汇：\n' + glossary.trim();
    }
    return prompt;
  }

  /**
   * 构建包含上下文的user message
   * @param {string[]} textsToTranslate - 要翻译的文本数组
   * @returns {string}
   */
  function buildUserMessage(textsToTranslate) {
    let message = '';

    // 添加上下文
    if (_contextHistory.length > 0) {
      message += '[上下文-仅供参考，不需要翻译]\n';
      for (const ctx of _contextHistory) {
        message += `原文：${ctx.original} → 译文：${ctx.translated}\n`;
      }
      message += '\n[以下是需要翻译的新字幕]\n';
    }

    // 添加待翻译文本（换行分隔）
    message += textsToTranslate.join('\n');

    return message;
  }

  /**
   * 添加翻译结果到上下文历史
   * @param {string} original - 原文
   * @param {string} translated - 译文
   */
  function addToContext(original, translated) {
    _contextHistory.push({ original, translated });
    if (_contextHistory.length > MAX_CONTEXT) {
      _contextHistory.shift();
    }
  }

  /**
   * 翻译单条或多条字幕文本（流式输出）
   * @param {string[]} texts - 要翻译的文本数组
   * @param {string} sourceLang - 源语言代码
   * @param {Object} settings - 用户设置
   * @param {Function} onToken - 流式token回调 (partialResult) => void
   * @returns {Promise<string[]>} 翻译结果数组
   */
  async function translate(texts, sourceLang, settings, onToken) {
    if (!texts || texts.length === 0) return [];

    // 检查缓存
    const results = new Array(texts.length).fill(null);
    const uncachedIndices = [];

    for (let i = 0; i < texts.length; i++) {
      const key = hashString(texts[i]);
      if (_cache.has(key)) {
        results[i] = _cache.get(key);
        SubtitleStats.cacheHits++;
      } else {
        uncachedIndices.push(i);
      }
    }

    // 全部命中缓存
    if (uncachedIndices.length === 0) {
      logInfo('全部命中缓存');
      return results;
    }

    // 提取未缓存的文本
    const uncachedTexts = uncachedIndices.map(i => texts[i]);

    // 通过并发控制器执行翻译
    return _limiter.run(async () => {
      const translated = await callDeepSeekAPI(uncachedTexts, sourceLang, settings, onToken);

      // 填充结果和缓存
      for (let j = 0; j < uncachedIndices.length; j++) {
        const idx = uncachedIndices[j];
        const translatedText = translated[j] || texts[idx]; // 失败时回退原文
        results[idx] = translatedText;

        // 缓存
        const key = hashString(texts[idx]);
        _cache.set(key, translatedText);

        // 添加到上下文
        addToContext(texts[idx], translatedText);
      }

      return results;
    });
  }

  /**
   * 调用DeepSeek API（流式）
   * @param {string[]} texts - 待翻译文本
   * @param {string} sourceLang - 源语言
   * @param {Object} settings - 设置
   * @param {Function} onToken - token回调
   * @returns {Promise<string[]>}
   */
  async function callDeepSeekAPI(texts, sourceLang, settings, onToken) {
    const { apiKey, apiUrl, modelName, glossary } = settings;

    if (!apiKey) {
      logError('未配置API Key');
      SubtitleStats.translationFailures++;
      return texts.map(() => null);
    }

    const systemPrompt = buildSystemPrompt(sourceLang, glossary);
    const userMessage = buildUserMessage(texts);

    const requestBody = {
      model: modelName || 'deepseek-chat',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMessage },
      ],
      stream: true,
      temperature: 0.3, // 低温度保证翻译一致性
      max_tokens: 2000,
    };

    // 支持重试机制：最多尝试2次
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await fetchWithTimeout(
          apiUrl || 'https://api.deepseek.com/v1/chat/completions',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`,
            },
            body: JSON.stringify(requestBody),
          },
          4000 // 4秒超时
        );

        if (!result.ok) {
          throw new Error(`API错误: ${result.status} ${result.statusText}`);
        }

        // 解析SSE流
        const translatedText = await parseSSEStream(result, onToken);
        SubtitleStats.apiCalls++;
        _consecutiveFailures = 0;

        // 按换行分割结果（多条字幕一一对应）
        const lines = translatedText.split('\n').map(l => l.trim()).filter(l => l.length > 0);

        // 如果返回行数和输入不匹配，尝试智能对齐
        if (lines.length === texts.length) {
          return lines;
        } else if (lines.length > texts.length) {
          // 返回了多余的行，取前N行
          return lines.slice(0, texts.length);
        } else {
          // 返回了较少的行，将整段翻译结果作为第一条，其余为null
          const aligned = new Array(texts.length).fill(null);
          for (let i = 0; i < lines.length; i++) {
            aligned[i] = lines[i];
          }
          // 把剩余的翻译文本合并到最后一个有效位置
          if (lines.length > 0 && lines.length < texts.length) {
            // 尝试将整段文本均分
            const fullText = translatedText.trim();
            if (texts.length === 1) {
              return [fullText];
            }
          }
          return aligned;
        }

      } catch (err) {
        logWarn(`翻译请求失败 (第${attempt + 1}次): ${err.message}`);

        if (attempt === 0) {
          // 第一次失败，等500ms后重试
          await new Promise(r => setTimeout(r, 500));
          continue;
        }

        // 重试也失败了
        SubtitleStats.translationFailures++;
        _consecutiveFailures++;
        SubtitleStats.consecutiveFailures = _consecutiveFailures;

        // 连续5次失败，弹出提示
        if (_consecutiveFailures >= 5 && !_failureAlertShown) {
          _failureAlertShown = true;
          showFailureAlert();
        }

        return texts.map(() => null); // 返回null表示失败
      }
    }

    return texts.map(() => null);
  }

  /**
   * 带超时的fetch
   * @param {string} url
   * @param {Object} options
   * @param {number} timeout - 超时毫秒数
   * @returns {Promise<Response>}
   */
  function fetchWithTimeout(url, options, timeout) {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
        reject(new Error('请求超时'));
      }, timeout);

      fetch(url, { ...options, signal: controller.signal })
        .then(response => {
          clearTimeout(timer);
          resolve(response);
        })
        .catch(err => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  /**
   * 解析SSE流，逐token拼接结果
   * @param {Response} response - fetch响应
   * @param {Function} onToken - token回调
   * @returns {Promise<string>} 完整翻译文本
   */
  async function parseSSEStream(response, onToken) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let fullText = '';
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // 按行解析SSE数据
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // 保留最后一个不完整的行

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data:')) continue;

          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') continue;

          try {
            const json = JSON.parse(data);
            const delta = json.choices?.[0]?.delta?.content;
            if (delta) {
              fullText += delta;
              if (onToken) onToken(fullText);
            }
          } catch (e) {
            // 忽略JSON解析错误（可能是不完整的数据）
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    return fullText;
  }

  /**
   * 显示连续翻译失败的提示
   */
  function showFailureAlert() {
    const alertDiv = document.createElement('div');
    alertDiv.id = 'yt-subtitle-trans-alert';
    alertDiv.style.cssText = `
      position: fixed; top: 20px; right: 20px; z-index: 99999;
      background: #ff4444; color: white; padding: 16px 24px;
      border-radius: 8px; font-size: 14px; font-family: sans-serif;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3); max-width: 360px;
      cursor: pointer; transition: opacity 0.3s;
    `;
    alertDiv.textContent = '⚠️ 字幕翻译连续失败，请检查API Key是否有效或网络是否正常。点击关闭此提示。';
    alertDiv.onclick = () => alertDiv.remove();
    document.body.appendChild(alertDiv);

    // 10秒后自动关闭
    setTimeout(() => {
      if (alertDiv.parentNode) {
        alertDiv.style.opacity = '0';
        setTimeout(() => alertDiv.remove(), 300);
      }
    }, 10000);
  }

  /**
   * 检查翻译是否标记为失败
   * @param {string} result - 翻译结果
   * @returns {boolean}
   */
  function isTranslationFailed(result) {
    return result === null || result === undefined;
  }

  /**
   * 从缓存中获取翻译结果
   * @param {string} text - 原文
   * @returns {string|undefined}
   */
  function getCached(text) {
    return _cache.get(hashString(text));
  }

  /**
   * 手动设置缓存
   * @param {string} original - 原文
   * @param {string} translated - 译文
   */
  function setCache(original, translated) {
    _cache.set(hashString(original), translated);
  }

  /**
   * 清空缓存和上下文（视频切换时调用）
   */
  function reset() {
    _cache.clear();
    _contextHistory.length = 0;
    _consecutiveFailures = 0;
    _failureAlertShown = false;
  }

  /**
   * 获取缓存大小
   * @returns {number}
   */
  function getCacheSize() {
    return _cache.size;
  }

  return {
    translate,
    getCached,
    setCache,
    isTranslationFailed,
    reset,
    getCacheSize,
    addToContext,
  };
})();
