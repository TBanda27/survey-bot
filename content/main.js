/**
 * Survey Bot Orchestrator
 * Detects, matches, fills ALL survey questions, then auto-advances to the next page.
 * Uses human-like delays between actions.
 */
(() => {
  if (window.__surveyBotLoaded) return;
  window.__surveyBotLoaded = true;

  // --- State ---
  let profile = null;
  let enabled = true;
  let running = false;
  let filledCount = 0;
  let detectedCount = 0;
  const filledElements = new WeakSet();
  let badge = null;
  let observer = null;
  let pipelineTimeout = null;

  // --- Config ---
  const DELAY_MIN = 500;      // Min ms between filling each question
  const DELAY_MAX = 2000;     // Max ms between filling each question
  const PAGE_DELAY_MIN = 3000; // Min ms before clicking Next
  const PAGE_DELAY_MAX = 5000; // Max ms before clicking Next
  const INITIAL_WAIT = 2000;   // Wait for page to settle before first scan
  const RESCAN_DEBOUNCE = 1000;

  // --- PrimeOpinion detection ---
  function isPrimeOpinion() {
    return location.hostname === 'app.primeopinion.com';
  }

  // --- Utility ---
  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // --- Badge UI ---
  function createBadge() {
    if (badge) return badge;
    badge = document.createElement('div');
    badge.id = 'sf-bot-badge';
    Object.assign(badge.style, {
      position: 'fixed',
      bottom: '16px',
      right: '16px',
      background: '#4a90d9',
      color: 'white',
      padding: '8px 14px',
      borderRadius: '20px',
      fontSize: '13px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      zIndex: '999999',
      boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
      cursor: 'default',
      transition: 'all 0.3s',
      opacity: '0.92',
      pointerEvents: 'none'
    });
    document.body.appendChild(badge);
    return badge;
  }

  function updateBadge(text, color) {
    if (!badge) createBadge();
    badge.textContent = text;
    badge.style.background = color || '#4a90d9';
  }

  function hideBadge() {
    if (badge) badge.style.display = 'none';
  }

  function showBadge() {
    if (badge) badge.style.display = '';
  }

  // --- Status to background ---
  function sendStatus() {
    try {
      chrome.runtime.sendMessage({
        action: 'statusUpdate',
        filled: filledCount,
        detected: detectedCount,
        running
      });
    } catch { /* context invalid */ }
  }

  // --- Check if a question is already answered ---
  function isAlreadyAnswered(question) {
    switch (question.type) {
      case 'radio':
        return question.elements && Array.from(question.elements).some(r => r.checked);
      case 'dropdown':
        return question.element && question.element.selectedIndex > 0;
      case 'text':
        return question.element && question.element.value && question.element.value.trim().length > 0;
      case 'checkbox':
        return question.elements && Array.from(question.elements).some(c => c.checked);
      default:
        return false;
    }
  }

  // --- Mark elements as processed ---
  function markProcessed(question) {
    if (question.element) question.element.setAttribute('data-sf-processed', '1');
    if (question.elements) {
      Array.from(question.elements).forEach(el => el.setAttribute('data-sf-processed', '1'));
    }
  }

  // --- Find Next/Continue/Submit button ---
  function findAdvanceButton() {
    // Common button selectors across survey platforms
    const selectors = [
      // Explicit next/continue buttons
      'button[id*="Next" i]',
      'button[id*="next" i]',
      'input[type="submit"][value*="Next" i]',
      'input[type="submit"][value*="Continue" i]',
      'input[type="button"][value*="Next" i]',
      'input[type="button"][value*="Continue" i]',
      'a[id*="Next" i]',
      // Qualtrics
      '#NextButton',
      '#nextButton',
      '.NextButton',
      '.SkinInner .Buttons #NextButton',
      // SurveyMonkey
      '.next-button',
      '[data-action="next"]',
      // Decipher / generic
      '.btn-next',
      '.survey-next',
      '.next_button',
      'button.next',
      // Arrow/icon buttons (PrimeOpinion qualification, etc.)
      'button[class*="arrow" i]',
      'button[class*="forward" i]',
      'button[class*="submit" i]',
      '[data-test-id*="next" i]',
      '[data-test-id*="submit" i]',
      '[data-test-id*="forward" i]',
      // General submit
      'input[type="submit"]',
    ];

    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && isVisible(btn)) return btn;
    }

    // Fallback: find by text content
    const textPatterns = /^(next|continue|submit|proceed|forward|>>|→|›|▶)$/i;
    const allButtons = document.querySelectorAll('button, input[type="submit"], input[type="button"], a.btn, a.button');
    for (const btn of allButtons) {
      const text = (btn.textContent || btn.value || '').trim();
      if (textPatterns.test(text) && isVisible(btn)) return btn;
    }

    // Broader match: buttons containing "next" or "continue"
    const broadPatterns = /\b(next|continue)\b/i;
    for (const btn of allButtons) {
      const text = (btn.textContent || btn.value || '').trim();
      if (broadPatterns.test(text) && isVisible(btn) && text.length < 30) return btn;
    }

    // Arrow icon buttons: look for small circular buttons containing SVG arrows or arrow characters
    const arrowButtons = document.querySelectorAll('button, [role="button"]');
    for (const btn of arrowButtons) {
      if (!isVisible(btn)) continue;
      // Small-ish button (icon button) with arrow SVG or arrow text
      const rect = btn.getBoundingClientRect();
      if (rect.width > 20 && rect.width < 80 && rect.height > 20 && rect.height < 80) {
        const inner = (btn.textContent || '').trim();
        const hasSvgArrow = btn.querySelector('svg') && (
          btn.querySelector('path[d*="arrow"]') ||
          btn.querySelector('[class*="arrow"]') ||
          btn.querySelector('polyline, polygon, line')
        );
        if (hasSvgArrow || /^[→▶›>➔➜➡]$/.test(inner)) {
          return btn;
        }
      }
    }

    return null;
  }

  function isVisible(el) {
    if (!el) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' &&
           style.visibility !== 'hidden' &&
           style.opacity !== '0' &&
           el.offsetWidth > 0 &&
           el.offsetHeight > 0;
  }

  // --- Core pipeline: fill all questions on the current page ---
  async function fillPage() {
    if (!running) return;

    updateBadge('Scanning...', '#f39c12');

    // Detect all questions
    const questions = SurveyDetector.detectQuestions();
    detectedCount = questions.length;

    if (questions.length === 0) {
      updateBadge('No questions found', '#95a5a6');
      sendStatus();
      // Might be a transition page or completion — try to advance anyway
      await tryAdvance();
      return;
    }

    updateBadge(`Filling 0/${questions.length}...`, '#f39c12');
    let pageFilledCount = 0;

    for (const question of questions) {
      if (!running) break;

      // Skip already-handled elements
      const key = question.element || (question.elements && question.elements[0]);
      if (!key || filledElements.has(key)) continue;
      if (isAlreadyAnswered(question)) {
        filledElements.add(key);
        continue;
      }

      // Try profile match first, then AI, fallback to random
      const match = SurveyMatcher.matchAndResolve(question.questionText, profile);
      let success = false;

      if (match) {
        success = SurveyFiller.fillQuestion(question, match.profileValue);
        if (success) {
          console.log(`[SurveyBot] Profile: "${question.questionText.substring(0, 50)}..." → ${match.profilePath}`);
        }
      }

      // AI answering (if profile match failed and SurveyAI is available)
      if (!success && typeof SurveyAI !== 'undefined') {
        try {
          const aiRaw = await SurveyAI.getAnswer(question, profile);
          if (aiRaw) {
            const resolved = SurveyAI.resolveAnswer(aiRaw, question);
            if (resolved) {
              if (question.type === 'checkbox' && Array.isArray(resolved)) {
                // For checkbox with multiple AI answers, fill each
                for (const val of resolved) {
                  SurveyFiller.fillQuestion(question, val);
                }
                success = true;
              } else {
                success = SurveyFiller.fillQuestion(question, resolved);
              }
              if (success) {
                console.log(`[SurveyBot] AI: "${question.questionText.substring(0, 50)}..." → "${Array.isArray(resolved) ? resolved.join(', ') : resolved}"`);
              }
            }
          }
        } catch (err) {
          console.warn('[SurveyBot] AI error:', err.message);
        }
      }

      if (!success) {
        success = SurveyFiller.fillQuestionRandom(question);
        if (success) {
          console.log(`[SurveyBot] Random: "${question.questionText.substring(0, 50)}..."`);
        }
      }

      if (success) {
        filledElements.add(key);
        markProcessed(question);
        filledCount++;
        pageFilledCount++;
        updateBadge(`Filling ${pageFilledCount}/${questions.length}...`, '#f39c12');
        sendStatus();

        // Human-like delay between questions
        await sleep(randInt(DELAY_MIN, DELAY_MAX));
      }
    }

    detectedCount = questions.length;
    updateBadge(`Filled ${pageFilledCount}/${questions.length}`, '#2ecc71');
    sendStatus();

    // Auto-advance after delay
    await tryAdvance();
  }

  // --- Auto-advance to next page ---
  async function tryAdvance() {
    if (!running) return;

    const btn = findAdvanceButton();
    if (!btn) {
      updateBadge('Done (no Next btn)', '#2ecc71');
      // Check if this might be a completion page
      if (isCompletionPage()) {
        updateBadge('Survey complete!', '#2ecc71');
        stop();
      }
      // Notify PrimeOpinion handler that fill pipeline is done
      if (isPrimeOpinion()) {
        document.dispatchEvent(new CustomEvent('surveybot:fillComplete'));
      }
      return;
    }

    // Wait before clicking Next (human-like)
    const delay = randInt(PAGE_DELAY_MIN, PAGE_DELAY_MAX);
    updateBadge(`Next in ${Math.round(delay / 1000)}s...`, '#3498db');
    await sleep(delay);

    if (!running) return;

    console.log(`[SurveyBot] Clicking Next: "${(btn.textContent || btn.value || '').trim()}"`);
    btn.click();
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // Wait for new page content to load
    updateBadge('Loading...', '#f39c12');
    await sleep(INITIAL_WAIT);

    // Re-run the pipeline for the next page
    if (running) {
      filledElements.delete; // WeakSet doesn't need clearing — new elements = new refs
      fillPage();
    }
  }

  // --- Detect survey completion page ---
  function isCompletionPage() {
    const bodyText = document.body.innerText.toLowerCase();
    const completionPhrases = [
      'thank you for completing',
      'survey is complete',
      'you have completed',
      'thanks for your time',
      'survey has been submitted',
      'responses have been recorded',
      'you\'re all done',
      'that completes',
      'end of survey',
      'finished the survey'
    ];
    return completionPhrases.some(phrase => bodyText.includes(phrase));
  }

  // --- Start the bot ---
  async function start() {
    const data = await chrome.storage.local.get(['profile', 'enabled']);
    profile = data.profile || {};
    enabled = data.enabled !== false;

    if (!enabled) {
      updateBadge('Disabled', '#95a5a6');
      return;
    }

    running = true;
    filledCount = 0;
    detectedCount = 0;

    // Clear previous processed markers
    document.querySelectorAll('[data-sf-processed]').forEach(el =>
      el.removeAttribute('data-sf-processed')
    );

    updateBadge('Starting...', '#4a90d9');
    sendStatus();

    // Initial delay for page to settle
    await sleep(INITIAL_WAIT);

    // Start filling
    fillPage();

    // Set up observer for dynamic content (re-scan if major DOM changes happen mid-fill)
    startObserver();
  }

  // --- Stop the bot ---
  function stop() {
    running = false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    clearTimeout(pipelineTimeout);
    if (!isPrimeOpinion()) {
      updateBadge('Stopped', '#e74c3c');
    }
    sendStatus();
  }

  // --- Expose public API for PrimeOpinion handler ---
  window.__surveyBot = {
    start,
    stop,
    isRunning: () => running
  };

  // --- MutationObserver for dynamic pages ---
  function startObserver() {
    if (observer) observer.disconnect();

    observer = new MutationObserver((mutations) => {
      if (!running) return;

      // Check for substantial new content (new questions loaded)
      const hasNewContent = mutations.some(m =>
        m.addedNodes.length > 3 ||
        (m.type === 'childList' && m.target.querySelector &&
         m.target.querySelector('input, select, textarea'))
      );

      if (hasNewContent) {
        clearTimeout(pipelineTimeout);
        pipelineTimeout = setTimeout(() => {
          if (running) fillPage();
        }, RESCAN_DEBOUNCE);
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  // --- Listen for startFilling event from PrimeOpinion handler ---
  document.addEventListener('surveybot:startFilling', () => {
    if (!running) {
      console.log('[SurveyBot] Received startFilling event from PrimeOpinion handler');
      start();
    }
  });

  // --- Message listener ---
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // On PrimeOpinion, let primeopinion.js handle start/stop/status
    if (isPrimeOpinion() && (msg.action === 'startPrimeOpinion' || msg.action === 'getStatus')) {
      return false; // Let primeopinion.js handle it
    }

    if (msg.action === 'fillNow' || msg.action === 'startBot') {
      start();
      sendResponse({ status: 'started' });
      return true;
    }

    if (msg.action === 'stopBot') {
      stop();
      sendResponse({ status: 'stopped' });
      return true;
    }

    if (msg.action === 'getStatus' && !isPrimeOpinion()) {
      sendResponse({ filled: filledCount, detected: detectedCount, running });
    }
  });

  // --- Listen for settings changes ---
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.profile) profile = changes.profile.newValue;
    if (changes.enabled !== undefined) {
      enabled = changes.enabled.newValue;
      if (!enabled && running) stop();
    }
  });

  // --- Auto-start on page load if enabled (not on PrimeOpinion) ---
  async function autoStart() {
    if (isPrimeOpinion()) return; // PrimeOpinion has its own lifecycle
    const data = await chrome.storage.local.get(['enabled', 'autoStart']);
    if (data.enabled !== false && data.autoStart) {
      start();
    }
  }

  autoStart();
})();
