/**
 * PrimeOpinion Survey Cycling Handler
 * State machine that automates the full workflow on app.primeopinion.com:
 * pick survey → wait for content → fill → detect completion → return to wall → repeat.
 */
(() => {
  if (window.__primeOpinionLoaded) return;
  window.__primeOpinionLoaded = true;

  // --- Constants ---
  const STATES = {
    IDLE: 'IDLE',
    BROWSING: 'BROWSING',
    CLICKING_PARTICIPATE: 'CLICKING_PARTICIPATE',
    WAITING_FOR_SURVEY: 'WAITING_FOR_SURVEY',
    FILLING: 'FILLING',
    COMPLETING: 'COMPLETING',
    RETURNING: 'RETURNING'
  };

  const SELECTORS = {
    surveyCard: '.list-item.new-survey-tile.survey-item',
    integrationContainer: '[data-test-id="ps-integration-container"]',
    integrationContainerFallback: '.integration-script-container',
    formElements: 'input, select, textarea, [role="radio"], [role="checkbox"]'
  };

  const DELAYS = {
    surveySelectMin: 3000,
    surveySelectMax: 8000,
    completionWaitMin: 2000,
    completionWaitMax: 5000,
    contentTimeout: 30000,
    returnSettleTime: 3000,
    fillCheckInterval: 2000,
    participateWaitMin: 1500,
    participateWaitMax: 3500,
    modalDetectTimeout: 30000,
    modalPollInterval: 500
  };

  const COMPLETION_PHRASES = [
    'thank you', 'completed', 'redirecting', 'survey is complete',
    'you have completed', 'thanks for your time', 'responses have been recorded',
    'you\'re all done', 'that completes', 'end of survey', 'finished the survey',
    'survey has been submitted'
  ];

  const DQ_PHRASES = [
    'not qualify', 'screened out', 'not eligible', 'disqualified',
    'does not match', 'quota full', 'do not qualify', 'don\'t qualify',
    'no longer available', 'not a match', 'screen out', 'quota has been met',
    'unfortunately', 'not the right fit'
  ];

  // --- State ---
  let state = STATES.IDLE;
  let attemptedSurveys = new Set();
  let completedCount = 0;
  let dqCount = 0;
  let contentObserver = null;
  let completionObserver = null;
  let contentTimeoutId = null;
  let fillCheckIntervalId = null;
  let currentSurveyId = null;

  // --- Utility ---
  function log(msg, ...args) {
    console.log(`[PrimeOpinion] ${msg}`, ...args);
  }

  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function isPrimeOpinionSite() {
    return location.hostname === 'app.primeopinion.com';
  }

  function getIntegrationContainer() {
    return document.querySelector(SELECTORS.integrationContainer) ||
           document.querySelector(SELECTORS.integrationContainerFallback);
  }

  function setState(newState) {
    const prev = state;
    state = newState;
    log(`State: ${prev} → ${newState}`);
    sendStats();
  }

  // --- Stats communication ---
  function sendStats() {
    try {
      chrome.runtime.sendMessage({
        action: 'primeOpinionStatus',
        state,
        completed: completedCount,
        disqualified: dqCount,
        attempted: attemptedSurveys.size,
        running: state !== STATES.IDLE
      });
    } catch { /* context invalid */ }
  }

  // --- Survey card selection ---
  function getUntriedCards() {
    const allCards = document.querySelectorAll(SELECTORS.surveyCard);
    return Array.from(allCards).filter(card => {
      const testId = card.getAttribute('data-test-id') || '';
      const uuid = testId.replace('ps-survey-', '');
      return uuid && !attemptedSurveys.has(uuid);
    });
  }

  function extractSurveyId(card) {
    const testId = card.getAttribute('data-test-id') || '';
    return testId.replace('ps-survey-', '');
  }

  // --- Content detection ---
  function hasFormElements(container) {
    if (!container) return false;
    return container.querySelector(SELECTORS.formElements) !== null;
  }

  function getContainerText(container) {
    if (!container) return '';
    return (container.innerText || container.textContent || '').toLowerCase();
  }

  function isCompletionText(text) {
    return COMPLETION_PHRASES.some(phrase => text.includes(phrase));
  }

  function isDQText(text) {
    return DQ_PHRASES.some(phrase => text.includes(phrase));
  }

  // --- Cleanup helpers ---
  function cleanupObservers() {
    if (contentObserver) {
      contentObserver.disconnect();
      contentObserver = null;
    }
    if (completionObserver) {
      completionObserver.disconnect();
      completionObserver = null;
    }
    clearTimeout(contentTimeoutId);
    contentTimeoutId = null;
    clearInterval(fillCheckIntervalId);
    fillCheckIntervalId = null;
  }

  // --- State: BROWSING ---
  async function doBrowsing() {
    setState(STATES.BROWSING);

    // Wait for the page to settle after returning
    await sleep(DELAYS.returnSettleTime);

    if (state !== STATES.BROWSING) return;

    const cards = getUntriedCards();
    if (cards.length === 0) {
      log('No more untried surveys. Stopping.');
      stop();
      return;
    }

    const card = cards[0];
    currentSurveyId = extractSurveyId(card);
    attemptedSurveys.add(currentSurveyId);

    // Human-like delay before clicking
    const delay = randInt(DELAYS.surveySelectMin, DELAYS.surveySelectMax);
    log(`Selecting survey ${currentSurveyId} in ${Math.round(delay / 1000)}s (${cards.length} remaining)`);
    await sleep(delay);

    if (state !== STATES.BROWSING) return;

    // Click the survey card
    card.click();
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    log(`Clicked survey card: ${currentSurveyId}`);

    doClickParticipate();
  }

  // --- State: CLICKING_PARTICIPATE ---
  // After clicking a survey card, a modal appears. It may contain:
  // 1. A "Participate" button (ready to start survey)
  // 2. Qualification/screening questions with an arrow (→) advance button
  // 3. DQ text (instant reject)
  // This handler deals with all three scenarios, filling qualification Qs as needed.
  async function doClickParticipate() {
    setState(STATES.CLICKING_PARTICIPATE);

    const startTime = Date.now();
    const QUAL_TIMEOUT = 30000; // 30s total for all qualification steps

    while (state === STATES.CLICKING_PARTICIPATE) {
      if (Date.now() - startTime > QUAL_TIMEOUT) {
        log('Timeout in qualification/participate flow — trying to proceed');
        doWaitForSurvey();
        return;
      }

      const modal = findVisibleModal();
      if (!modal) {
        await sleep(DELAYS.modalPollInterval);
        continue;
      }

      const modalText = (modal.innerText || modal.textContent || '').toLowerCase();

      // Check for DQ
      if (isDQText(modalText)) {
        log('DQ detected in modal');
        dqCount++;
        dismissModal();
        doCompleting('dq');
        return;
      }

      // Check for Participate button (survey is ready)
      const participateBtn = findParticipateButton(modal);
      if (participateBtn) {
        const delay = randInt(DELAYS.participateWaitMin, DELAYS.participateWaitMax);
        log(`Found Participate button, clicking in ${Math.round(delay / 1000)}s...`);
        await sleep(delay);
        if (state !== STATES.CLICKING_PARTICIPATE) return;

        participateBtn.click();
        participateBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        log('Clicked Participate button');
        doWaitForSurvey();
        return;
      }

      // Check for qualification questions (radio buttons, checkboxes, dropdowns in modal)
      const qualQuestion = detectQualificationQuestion(modal);
      if (qualQuestion) {
        log(`Qualification Q: "${qualQuestion.questionText.substring(0, 60)}..." (${qualQuestion.type}, ${qualQuestion.options.length} options)`);

        // Fill the qualification question
        const filled = await fillQualificationQuestion(qualQuestion);
        if (filled) {
          // Human-like delay before clicking the arrow/advance button
          await sleep(randInt(800, 1800));
          if (state !== STATES.CLICKING_PARTICIPATE) return;

          // Find and click the arrow/next button
          const advBtn = findModalAdvanceButton(modal);
          if (advBtn) {
            advBtn.click();
            advBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            log('Clicked qualification advance button');
          } else {
            log('No advance button found in qualification modal');
          }

          // Wait for next question or transition
          await sleep(1000);
          continue;
        } else {
          log('Failed to fill qualification question');
        }
      }

      await sleep(DELAYS.modalPollInterval);
    }
  }

  // --- Modal & Qualification Helpers ---

  function findVisibleModal() {
    const selectors = [
      '[role="dialog"]', '.modal', '.dialog',
      '[class*="modal"]', '[class*="dialog"]', '[class*="popup"]',
      '[class*="overlay-content"]', '[class*="qualification"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0) return el;
    }
    return null;
  }

  function findParticipateButton(container) {
    const scope = container || document;
    const candidates = scope.querySelectorAll('button, a.btn, a[role="button"], [class*="btn"]');
    for (const el of candidates) {
      const text = (el.textContent || '').trim().toLowerCase();
      if (text === 'participate' || text === 'start survey' || text === 'begin survey' ||
          text === 'take survey' || text === 'start' || text === 'begin') {
        if (el.offsetWidth > 0 && el.offsetHeight > 0) return el;
      }
    }
    const testIdBtn = scope.querySelector(
      '[data-test-id*="participate" i], [data-test-id*="start-survey" i]'
    );
    if (testIdBtn && testIdBtn.offsetWidth > 0) return testIdBtn;
    return null;
  }

  function detectQualificationQuestion(modal) {
    // Look for radio buttons in the modal
    const radios = modal.querySelectorAll('input[type="radio"]');
    if (radios.length > 0) {
      const groups = {};
      radios.forEach(r => {
        const name = r.getAttribute('name') || 'default';
        if (!groups[name]) groups[name] = [];
        groups[name].push(r);
      });
      const groupName = Object.keys(groups)[0];
      const groupRadios = groups[groupName];
      return {
        type: 'radio',
        questionText: extractModalQuestionText(modal),
        options: extractModalOptions(groupRadios),
        elements: groupRadios
      };
    }

    // Look for checkboxes
    const checkboxes = modal.querySelectorAll('input[type="checkbox"]');
    if (checkboxes.length > 1) {
      return {
        type: 'checkbox',
        questionText: extractModalQuestionText(modal),
        options: extractModalOptions(Array.from(checkboxes)),
        elements: Array.from(checkboxes)
      };
    }

    // Look for select dropdown
    const select = modal.querySelector('select');
    if (select) {
      const options = Array.from(select.options)
        .filter(o => o.value && o.value !== '')
        .map(o => ({ text: o.textContent.trim(), value: o.value, element: o }));
      return {
        type: 'dropdown',
        questionText: extractModalQuestionText(modal),
        options: options,
        element: select
      };
    }

    // Look for clickable option items (custom radio — styled divs/spans acting as options)
    const clickableOptions = modal.querySelectorAll('[class*="option"], [class*="answer"], [class*="choice"], [class*="item"]');
    const viableOptions = Array.from(clickableOptions).filter(el => {
      const text = el.textContent.trim();
      return text.length > 0 && text.length < 200 && el.offsetWidth > 0 && el.offsetHeight > 0;
    });
    if (viableOptions.length >= 2) {
      return {
        type: 'radio',
        questionText: extractModalQuestionText(modal),
        options: viableOptions.map(el => ({ text: el.textContent.trim(), element: el })),
        elements: viableOptions
      };
    }

    // Look for text input
    const textInput = modal.querySelector('input[type="text"]:not([readonly]), textarea:not([readonly])');
    if (textInput && textInput.offsetWidth > 0) {
      return {
        type: 'text',
        questionText: extractModalQuestionText(modal),
        options: [],
        element: textInput
      };
    }

    return null;
  }

  function extractModalQuestionText(modal) {
    const selectors = [
      'h1', 'h2', 'h3', 'h4',
      '[class*="question"]', '[class*="title"]',
      'p', 'label', 'legend'
    ];
    for (const sel of selectors) {
      const el = modal.querySelector(sel);
      if (el) {
        const text = el.textContent.trim();
        // Ignore short UI labels and titles like "Qualification"
        if (text.length > 10 && text.length < 500 &&
            !(/^(qualification|just a few questions)$/i.test(text))) {
          return text;
        }
      }
    }
    // Fallback: first substantial text in modal
    const allText = (modal.innerText || '').split('\n');
    for (const line of allText) {
      const trimmed = line.trim();
      if (trimmed.length > 15 && trimmed.length < 500 && trimmed.includes('?')) {
        return trimmed;
      }
    }
    return modal.innerText ? modal.innerText.substring(0, 200).trim() : '';
  }

  function extractModalOptions(inputs) {
    return Array.from(inputs).map(input => {
      // Check for label[for]
      if (input.id) {
        const label = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
        if (label) return { text: label.textContent.trim(), element: input };
      }
      // Parent label
      const parentLabel = input.closest('label');
      if (parentLabel) {
        const clone = parentLabel.cloneNode(true);
        clone.querySelectorAll('input, select, textarea').forEach(el => el.remove());
        const text = clone.textContent.trim();
        if (text) return { text, element: input };
      }
      // Adjacent sibling
      const next = input.nextElementSibling;
      if (next && (next.tagName === 'LABEL' || next.tagName === 'SPAN')) {
        return { text: next.textContent.trim(), element: input };
      }
      // Closest list item or container text
      const container = input.closest('li, [class*="option"], [class*="item"], [class*="choice"]');
      if (container) {
        const clone = container.cloneNode(true);
        clone.querySelectorAll('input, svg').forEach(el => el.remove());
        const text = clone.textContent.trim();
        if (text) return { text, element: input };
      }
      // aria-label
      const ariaLabel = input.getAttribute('aria-label');
      if (ariaLabel) return { text: ariaLabel, element: input };
      return { text: input.value || '', element: input };
    }).filter(opt => opt.text);
  }

  async function fillQualificationQuestion(question) {
    // Load profile
    const data = await chrome.storage.local.get('profile');
    const profile = data.profile || {};

    // Try profile match first
    const match = (typeof SurveyMatcher !== 'undefined')
      ? SurveyMatcher.matchAndResolve(question.questionText, profile)
      : null;

    let answerValue = null;

    if (match) {
      answerValue = match.profileValue;
      log(`Qualification profile match: ${match.profilePath}`);
    } else if (typeof SurveyAI !== 'undefined') {
      // Use AI
      try {
        const aiRaw = await SurveyAI.getAnswer(question, profile);
        if (aiRaw) {
          answerValue = SurveyAI.resolveAnswer(aiRaw, question);
          log(`Qualification AI answer: "${answerValue}"`);
        }
      } catch (err) {
        log('Qualification AI error: ' + err.message);
      }
    }

    if (!answerValue) {
      // Fallback: pick a plausible option using filler
      if (typeof SurveyFiller !== 'undefined') {
        const success = SurveyFiller.fillQuestionRandom(question);
        log(`Qualification random fill: ${success}`);
        return success;
      }
      return false;
    }

    // Fill with the resolved answer
    if (typeof SurveyFiller !== 'undefined') {
      if (question.type === 'checkbox' && Array.isArray(answerValue)) {
        for (const val of answerValue) {
          SurveyFiller.fillQuestion(question, val);
        }
        return true;
      }
      return SurveyFiller.fillQuestion(question, answerValue);
    }

    // Manual fill if SurveyFiller not available
    if (question.type === 'radio' && question.options.length > 0) {
      const pick = question.options[0];
      pick.element.checked = true;
      pick.element.click();
      pick.element.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    return false;
  }

  function findModalAdvanceButton(modal) {
    // Look for arrow/next/submit/forward buttons inside the modal
    const selectors = [
      'button[class*="arrow" i]',
      'button[class*="forward" i]',
      'button[class*="next" i]',
      'button[class*="submit" i]',
      '[data-test-id*="next" i]',
      '[data-test-id*="submit" i]',
      '[data-test-id*="forward" i]',
      '[data-test-id*="arrow" i]',
    ];
    for (const sel of selectors) {
      const btn = modal.querySelector(sel);
      if (btn && btn.offsetWidth > 0 && btn.offsetHeight > 0) return btn;
    }

    // Look for circular icon buttons with SVG arrows or arrow characters
    const buttons = modal.querySelectorAll('button, [role="button"]');
    for (const btn of buttons) {
      if (btn.offsetWidth <= 0 || btn.offsetHeight <= 0) continue;
      const text = (btn.textContent || '').trim();
      // Skip if this is the Participate button or close button
      if (/participate|start|close|cancel|skip/i.test(text)) continue;

      const rect = btn.getBoundingClientRect();
      // Icon-sized button
      if (rect.width >= 20 && rect.width <= 80 && rect.height >= 20 && rect.height <= 80) {
        const hasSvg = btn.querySelector('svg');
        if (hasSvg || /^[→▶›>➔➜➡]$/.test(text) || text === '') {
          // Empty button with SVG inside is likely an arrow icon button
          if (hasSvg || /[→▶›>➔➜➡]/.test(text)) return btn;
        }
      }

      // Text-based advance
      if (/^(next|continue|submit|forward|>>|→)$/i.test(text)) return btn;
    }

    // Broader: any button with arrow-like SVG inside the modal
    const svgButtons = modal.querySelectorAll('button svg, [role="button"] svg');
    for (const svg of svgButtons) {
      const btn = svg.closest('button, [role="button"]');
      if (btn && btn.offsetWidth > 0) {
        const btnText = (btn.textContent || '').trim().toLowerCase();
        if (!(/participate|start|close|cancel|skip|search/.test(btnText))) {
          return btn;
        }
      }
    }

    return null;
  }

  function getVisibleModalText() {
    const modal = findVisibleModal();
    if (modal) return (modal.innerText || modal.textContent || '').toLowerCase();
    return '';
  }

  function dismissModal() {
    const closeSelectors = [
      '[aria-label="Close"]', '[aria-label="close"]',
      'button.close', '.modal-close', '[class*="close"]',
      'button[class*="dismiss"]'
    ];
    for (const sel of closeSelectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetWidth > 0) {
        btn.click();
        log('Dismissed modal via close button');
        return;
      }
    }
    const backdrop = document.querySelector('.modal-backdrop, [class*="overlay"], [class*="backdrop"]');
    if (backdrop) {
      backdrop.click();
      log('Dismissed modal via backdrop click');
    }
  }

  // --- State: WAITING_FOR_SURVEY ---
  function doWaitForSurvey() {
    setState(STATES.WAITING_FOR_SURVEY);

    const container = getIntegrationContainer();

    // If content is already there with form elements, go straight to filling
    if (container && hasFormElements(container)) {
      log('Form content already present');
      doFilling();
      return;
    }

    // Set up MutationObserver to watch for form elements appearing
    const target = container || document.body;
    contentObserver = new MutationObserver(() => {
      const ic = getIntegrationContainer();
      if (ic && hasFormElements(ic)) {
        log('Form content detected in integration container');
        cleanupObservers();
        doFilling();
      }

      // Also check for immediate DQ/completion (sometimes surveys reject instantly)
      if (ic) {
        const text = getContainerText(ic);
        if (isDQText(text)) {
          log('Immediate disqualification detected');
          cleanupObservers();
          dqCount++;
          doCompleting('dq');
          return;
        }
        if (isCompletionText(text)) {
          log('Immediate completion detected');
          cleanupObservers();
          completedCount++;
          doCompleting('complete');
          return;
        }
      }
    });

    contentObserver.observe(target, {
      childList: true,
      subtree: true
    });

    // Timeout: if no content after 30s, mark as failed and move on
    contentTimeoutId = setTimeout(() => {
      if (state === STATES.WAITING_FOR_SURVEY) {
        log(`Timeout waiting for survey content (${currentSurveyId})`);
        cleanupObservers();
        doCompleting('timeout');
      }
    }, DELAYS.contentTimeout);
  }

  // --- State: FILLING ---
  function doFilling() {
    setState(STATES.FILLING);

    // Trigger main.js fill pipeline
    if (window.__surveyBot && typeof window.__surveyBot.start === 'function') {
      log('Starting fill pipeline via window.__surveyBot.start()');
      window.__surveyBot.start();
    } else {
      log('Warning: window.__surveyBot not available, dispatching event');
      document.dispatchEvent(new CustomEvent('surveybot:startFilling'));
    }

    // Start watching for completion/DQ while filling
    startCompletionWatch();
    startFillCheck();
  }

  // --- Completion/DQ monitoring during fill ---
  function startCompletionWatch() {
    const container = getIntegrationContainer();
    if (!container) return;

    completionObserver = new MutationObserver(() => {
      if (state !== STATES.FILLING) return;

      const ic = getIntegrationContainer();
      if (!ic) {
        // Container removed entirely — survey ended
        log('Integration container removed — survey ended');
        handleSurveyEnd('complete');
        return;
      }

      const text = getContainerText(ic);

      if (isDQText(text)) {
        log('Disqualification detected during fill');
        handleSurveyEnd('dq');
        return;
      }

      if (isCompletionText(text)) {
        log('Completion detected during fill');
        handleSurveyEnd('complete');
        return;
      }

      // Check if container was cleared (no meaningful child content)
      if (ic.children.length === 0 || (ic.innerText || '').trim().length === 0) {
        log('Integration container cleared — survey ended');
        handleSurveyEnd('complete');
        return;
      }
    });

    completionObserver.observe(container.parentElement || document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });

    // Also watch for URL changes (SPA navigation back to wall)
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onHashChange);
  }

  function onPopState() {
    if (state === STATES.FILLING || state === STATES.COMPLETING) {
      if (location.pathname === '/surveys' || location.pathname.endsWith('/surveys')) {
        log('URL changed back to survey wall');
        handleSurveyEnd('navigated');
      }
    }
  }

  function onHashChange() {
    onPopState();
  }

  // --- Fill completion check (poll for idle fill pipeline) ---
  function startFillCheck() {
    fillCheckIntervalId = setInterval(() => {
      if (state !== STATES.FILLING) {
        clearInterval(fillCheckIntervalId);
        return;
      }

      // Check if main.js fill pipeline is idle (not running)
      if (window.__surveyBot && !window.__surveyBot.isRunning()) {
        // Fill pipeline stopped — check if there are still questions or next button
        const container = getIntegrationContainer();
        if (!container) return;

        const hasQuestions = hasFormElements(container);
        const text = getContainerText(container);

        if (isCompletionText(text)) {
          handleSurveyEnd('complete');
        } else if (isDQText(text)) {
          handleSurveyEnd('dq');
        } else if (!hasQuestions) {
          // No form elements and filler stopped — likely done
          log('Fill pipeline idle and no form elements — assuming complete');
          handleSurveyEnd('complete');
        }
        // If there are still questions, the filler may restart via its own observer
      }
    }, DELAYS.fillCheckInterval);
  }

  function handleSurveyEnd(reason) {
    if (state !== STATES.FILLING && state !== STATES.WAITING_FOR_SURVEY) return;

    // Stop main.js fill pipeline
    if (window.__surveyBot && typeof window.__surveyBot.stop === 'function') {
      window.__surveyBot.stop();
    }

    cleanupObservers();
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('hashchange', onHashChange);

    if (reason === 'dq') {
      dqCount++;
      log(`Survey ${currentSurveyId} — disqualified (total DQ: ${dqCount})`);
    } else if (reason === 'complete') {
      completedCount++;
      log(`Survey ${currentSurveyId} — completed (total: ${completedCount})`);
    } else {
      log(`Survey ${currentSurveyId} — ended (${reason})`);
    }

    doCompleting(reason);
  }

  // --- State: COMPLETING ---
  async function doCompleting(reason) {
    setState(STATES.COMPLETING);

    const delay = randInt(DELAYS.completionWaitMin, DELAYS.completionWaitMax);
    log(`Waiting ${Math.round(delay / 1000)}s before returning to wall...`);
    await sleep(delay);

    if (state !== STATES.COMPLETING) return;

    doReturning();
  }

  // --- State: RETURNING ---
  async function doReturning() {
    setState(STATES.RETURNING);

    // Check if we're already on the survey wall
    if (location.pathname === '/surveys' || location.pathname.endsWith('/surveys')) {
      log('Already on survey wall');
      doBrowsing();
      return;
    }

    // Try navigating back to the survey listing
    log('Navigating back to /surveys');
    window.history.pushState(null, '', '/surveys');
    window.dispatchEvent(new PopStateEvent('popstate'));

    // If the SPA didn't pick up the pushState, try direct navigation
    await sleep(1500);
    if (state !== STATES.RETURNING) return;

    // Check if we actually navigated
    const cards = document.querySelectorAll(SELECTORS.surveyCard);
    if (cards.length > 0) {
      log('Survey wall loaded');
      doBrowsing();
      return;
    }

    // Fallback: direct location change
    log('Fallback: navigating via location.href');
    location.href = '/surveys';
  }

  // --- Listen for surveybot:fillComplete from main.js ---
  document.addEventListener('surveybot:fillComplete', () => {
    if (state === STATES.FILLING) {
      log('Received fillComplete event from main.js');
      const container = getIntegrationContainer();
      const text = container ? getContainerText(container) : '';

      if (isDQText(text)) {
        handleSurveyEnd('dq');
      } else {
        handleSurveyEnd('complete');
      }
    }
  });

  // --- Public API ---
  function start() {
    if (state !== STATES.IDLE) {
      log('Already running');
      return;
    }

    log('Starting PrimeOpinion survey cycling');
    attemptedSurveys.clear();
    completedCount = 0;
    dqCount = 0;
    currentSurveyId = null;
    doBrowsing();
  }

  function stop() {
    log('Stopping PrimeOpinion survey cycling');
    cleanupObservers();
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('hashchange', onHashChange);

    // Stop main.js fill pipeline too
    if (window.__surveyBot && typeof window.__surveyBot.stop === 'function') {
      window.__surveyBot.stop();
    }

    setState(STATES.IDLE);
  }

  // Expose on window
  window.__primeOpinion = {
    start,
    stop,
    getState: () => state,
    getStats: () => ({
      state,
      completed: completedCount,
      disqualified: dqCount,
      attempted: attemptedSurveys.size
    }),
    isRunning: () => state !== STATES.IDLE
  };

  // Only activate on PrimeOpinion
  if (!isPrimeOpinionSite()) {
    log('Not on PrimeOpinion — handler inactive');
    return;
  }

  // --- Message listener ---
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.action === 'startPrimeOpinion') {
      start();
      sendResponse({ status: 'started' });
      return true;
    }

    if (msg.action === 'stopBot' || msg.action === 'stopPrimeOpinion') {
      stop();
      sendResponse({ status: 'stopped' });
      return true;
    }

    if (msg.action === 'getStatus') {
      sendResponse({
        filled: completedCount,
        detected: attemptedSurveys.size,
        running: state !== STATES.IDLE,
        primeOpinion: true,
        state,
        completed: completedCount,
        disqualified: dqCount,
        attempted: attemptedSurveys.size
      });
      return true;
    }
  });

  log('PrimeOpinion handler loaded');
})();
