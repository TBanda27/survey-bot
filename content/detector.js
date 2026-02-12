/**
 * Survey Question Detector
 * Scans the page for common survey question patterns and extracts structured data.
 */
const SurveyDetector = (() => {
  /**
   * Find the question container wrapping an element by walking up the DOM.
   */
  function findQuestionContainer(el) {
    let current = el.parentElement;
    const stopTags = ['FORM', 'BODY', 'HTML', 'MAIN'];
    let best = null;

    while (current && !stopTags.includes(current.tagName)) {
      // Common survey question wrapper patterns
      const cls = current.className || '';
      const role = current.getAttribute('role') || '';
      const id = current.id || '';

      if (
        /question|qcontainer|survey-item|field-row|qrow|QuestionOuter|QuestionBody/i.test(cls) ||
        /question|group|radiogroup/i.test(role) ||
        /question|QR|QID/i.test(id) ||
        current.tagName === 'FIELDSET'
      ) {
        return current;
      }

      // Heuristic: container with both label-like text and input elements
      if (
        current.querySelector('label, .question-text, .label, legend') &&
        current.querySelector('input, select, textarea')
      ) {
        best = current;
      }

      current = current.parentElement;
    }

    return best || el.parentElement;
  }

  /**
   * Extract question text from a container element.
   */
  function extractQuestionText(container) {
    if (!container) return '';

    // Priority order for finding question text
    const selectors = [
      'legend',
      '.question-text',
      '.QuestionText',
      '.question_text',
      '.qtext',
      '.question-title',
      '[class*="question"][class*="text"]',
      '[class*="Question"][class*="Text"]',
      'label:first-of-type',
      'h2', 'h3', 'h4',
      'p:first-of-type'
    ];

    for (const sel of selectors) {
      const el = container.querySelector(sel);
      if (el) {
        const text = el.textContent.trim();
        if (text.length > 5 && text.length < 500) return text;
      }
    }

    // Try aria-label on the container
    const ariaLabel = container.getAttribute('aria-label') || container.getAttribute('aria-labelledby');
    if (ariaLabel) {
      const labelEl = document.getElementById(ariaLabel);
      if (labelEl) return labelEl.textContent.trim();
      if (ariaLabel.length > 5) return ariaLabel;
    }

    // Fallback: first meaningful text node
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent.trim();
      if (text.length > 5 && text.length < 500) return text;
    }

    return '';
  }

  /**
   * Extract option labels from a set of inputs.
   */
  function extractOptions(inputs) {
    return Array.from(inputs).map(input => {
      // Check for explicit label
      const id = input.id;
      if (id) {
        const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (label) return { text: label.textContent.trim(), element: input };
      }

      // Check parent label
      const parentLabel = input.closest('label');
      if (parentLabel) {
        // Get text excluding nested input text
        const clone = parentLabel.cloneNode(true);
        clone.querySelectorAll('input, select, textarea').forEach(el => el.remove());
        const text = clone.textContent.trim();
        if (text) return { text, element: input };
      }

      // Check adjacent text / sibling labels
      const next = input.nextElementSibling;
      if (next && (next.tagName === 'LABEL' || next.tagName === 'SPAN')) {
        return { text: next.textContent.trim(), element: input };
      }

      // aria-label
      const ariaLabel = input.getAttribute('aria-label');
      if (ariaLabel) return { text: ariaLabel, element: input };

      // value attribute as last resort
      return { text: input.value || '', element: input };
    }).filter(opt => opt.text);
  }

  /**
   * Detect all survey questions on the page.
   * Returns an array of question objects.
   */
  function detectQuestions() {
    const questions = [];
    const processed = new Set();

    // 1. Radio button groups
    const radioInputs = document.querySelectorAll('input[type="radio"]:not([data-sf-processed])');
    const radioGroups = {};
    radioInputs.forEach(radio => {
      const name = radio.getAttribute('name');
      if (!name) return;
      if (!radioGroups[name]) radioGroups[name] = [];
      radioGroups[name].push(radio);
    });

    for (const [name, radios] of Object.entries(radioGroups)) {
      if (processed.has('radio-' + name)) continue;
      processed.add('radio-' + name);

      const container = findQuestionContainer(radios[0]);
      const questionText = extractQuestionText(container);
      const options = extractOptions(radios);

      if (questionText || options.length > 0) {
        questions.push({
          questionText,
          type: 'radio',
          container,
          name,
          options,
          elements: radios
        });
      }
    }

    // 2. Select dropdowns
    const selects = document.querySelectorAll('select:not([data-sf-processed])');
    selects.forEach(select => {
      const container = findQuestionContainer(select);
      const questionText = extractQuestionText(container);
      const options = Array.from(select.options)
        .filter(opt => opt.value && opt.value !== '' && !opt.disabled)
        .map(opt => ({ text: opt.textContent.trim(), value: opt.value, element: opt }));

      if (questionText || options.length > 0) {
        questions.push({
          questionText,
          type: 'dropdown',
          container,
          element: select,
          options
        });
      }
    });

    // 3. Text inputs
    const textInputs = document.querySelectorAll(
      'input[type="text"]:not([data-sf-processed]):not([readonly]):not([hidden]), ' +
      'input[type="number"]:not([data-sf-processed]):not([readonly]):not([hidden]), ' +
      'input:not([type]):not([data-sf-processed]):not([readonly]):not([hidden]), ' +
      'textarea:not([data-sf-processed]):not([readonly]):not([hidden])'
    );
    textInputs.forEach(input => {
      // Skip search, hidden, or tiny fields
      if (input.offsetWidth < 30 || input.offsetHeight < 10) return;
      if (input.type === 'search' || input.type === 'password') return;

      const container = findQuestionContainer(input);
      const questionText = extractQuestionText(container) ||
        input.getAttribute('aria-label') ||
        input.getAttribute('placeholder') || '';

      if (questionText) {
        questions.push({
          questionText,
          type: 'text',
          container,
          element: input,
          options: []
        });
      }
    });

    // 4. Checkbox groups
    const checkboxInputs = document.querySelectorAll('input[type="checkbox"]:not([data-sf-processed])');
    const checkboxGroups = {};
    checkboxInputs.forEach(cb => {
      const name = cb.getAttribute('name') || 'unnamed-' + (cb.closest('[class*="question"]')?.className || 'group');
      if (!checkboxGroups[name]) checkboxGroups[name] = [];
      checkboxGroups[name].push(cb);
    });

    for (const [name, checkboxes] of Object.entries(checkboxGroups)) {
      if (processed.has('cb-' + name)) continue;
      processed.add('cb-' + name);

      // Skip single toggles (likely not survey questions)
      if (checkboxes.length < 2) continue;

      const container = findQuestionContainer(checkboxes[0]);
      const questionText = extractQuestionText(container);
      const options = extractOptions(checkboxes);

      if (questionText || options.length > 0) {
        questions.push({
          questionText,
          type: 'checkbox',
          container,
          name,
          options,
          elements: checkboxes
        });
      }
    }

    return questions;
  }

  return { detectQuestions, findQuestionContainer, extractQuestionText };
})();
