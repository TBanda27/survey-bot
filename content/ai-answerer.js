/**
 * AI Question Answerer
 * Bridges the content script fill pipeline to the background service worker
 * for AI-powered survey answering via Groq / Gemini APIs.
 */
const SurveyAI = (() => {
  const TIMEOUT_MS = 8000;

  /**
   * Format a question object into a prompt-friendly structure for the AI.
   */
  function formatQuestion(question) {
    const data = {
      questionText: (question.questionText || '').trim(),
      type: question.type,
      options: []
    };

    if (question.options && question.options.length > 0) {
      data.options = question.options.map((opt, i) => ({
        index: i + 1,
        text: (opt.text || '').trim()
      })).filter(o => o.text);
    }

    return data;
  }

  /**
   * Ask the AI for an answer to a survey question.
   * Returns the answer string, or null if AI is unavailable/times out.
   */
  function getAnswer(question, profile) {
    return new Promise((resolve) => {
      const formatted = formatQuestion(question);

      if (!formatted.questionText && formatted.options.length === 0) {
        resolve(null);
        return;
      }

      const timeoutId = setTimeout(() => {
        console.log('[SurveyBot] AI timeout for:', formatted.questionText.substring(0, 50));
        resolve(null);
      }, TIMEOUT_MS);

      try {
        chrome.runtime.sendMessage({
          action: 'askAI',
          question: formatted.questionText,
          options: formatted.options,
          type: formatted.type,
          profile: profile
        }, (response) => {
          clearTimeout(timeoutId);
          if (chrome.runtime.lastError) {
            console.log('[SurveyBot] AI message error:', chrome.runtime.lastError.message);
            resolve(null);
            return;
          }
          if (response && response.answer) {
            resolve(response.answer);
          } else {
            resolve(null);
          }
        });
      } catch (err) {
        clearTimeout(timeoutId);
        console.log('[SurveyBot] AI send error:', err.message);
        resolve(null);
      }
    });
  }

  /**
   * Given an AI answer string and a question with options,
   * find the best matching option to fill.
   * For text questions, returns the answer directly.
   */
  function resolveAnswer(answer, question) {
    if (!answer) return null;

    const answerClean = answer.trim();

    // For text/textarea questions, return the text directly
    if (question.type === 'text') {
      return answerClean;
    }

    // For choice-based questions (radio, dropdown, checkbox), match the AI answer to an option
    if (!question.options || question.options.length === 0) return answerClean;

    // Try exact number match first (AI might reply "2" for option #2)
    const numMatch = answerClean.match(/^(\d+)$/);
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10) - 1;
      if (idx >= 0 && idx < question.options.length) {
        return question.options[idx].text;
      }
    }

    // Try exact text match
    const lowerAnswer = answerClean.toLowerCase();
    for (const opt of question.options) {
      if (opt.text.toLowerCase() === lowerAnswer) {
        return opt.text;
      }
    }

    // Try substring containment (AI answer contains option or vice versa)
    for (const opt of question.options) {
      const optLower = opt.text.toLowerCase();
      if (lowerAnswer.includes(optLower) || optLower.includes(lowerAnswer)) {
        return opt.text;
      }
    }

    // Fuzzy: use SurveyFiller's fuzzy matching if available
    if (typeof SurveyFiller !== 'undefined' && SurveyFiller.findBestOption) {
      const best = SurveyFiller.findBestOption(question.options, answerClean);
      if (best) return best.text;
    }

    // For checkbox, the AI might return multiple comma-separated values
    if (question.type === 'checkbox' && answerClean.includes(',')) {
      const parts = answerClean.split(',').map(s => s.trim().toLowerCase());
      const matched = [];
      for (const part of parts) {
        for (const opt of question.options) {
          const optLower = opt.text.toLowerCase();
          if (optLower.includes(part) || part.includes(optLower)) {
            matched.push(opt.text);
            break;
          }
        }
      }
      if (matched.length > 0) return matched;
    }

    // Last resort: return the raw answer text (filler will do its own fuzzy match)
    return answerClean;
  }

  return { getAnswer, resolveAnswer, formatQuestion };
})();
