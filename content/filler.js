/**
 * Survey Form Filler
 * Fills form elements with profile values or random plausible answers.
 * Dispatches proper events for JS framework compatibility.
 */
const SurveyFiller = (() => {

  /**
   * Normalize text for fuzzy comparison.
   */
  function normalize(text) {
    return String(text).toLowerCase().trim()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ');
  }

  /**
   * Fuzzy match score between two strings (0-1).
   */
  function fuzzyScore(a, b) {
    const na = normalize(a);
    const nb = normalize(b);

    if (na === nb) return 1.0;
    if (na.includes(nb) || nb.includes(na)) return 0.9;

    const wordsA = na.split(' ');
    const wordsB = nb.split(' ');
    const shorter = wordsA.length < wordsB.length ? wordsA : wordsB;
    const longer = wordsA.length < wordsB.length ? nb : na;
    const wordHits = shorter.filter(w => longer.includes(w)).length;
    if (wordHits === shorter.length && shorter.length > 0) return 0.8;
    if (wordHits > 0) return 0.3 + (0.4 * wordHits / shorter.length);

    return 0;
  }

  /**
   * Find the best matching option from a list given a profile value.
   */
  function findBestOption(options, profileValue) {
    const valStr = String(profileValue);
    let best = null;
    let bestScore = 0.25;

    for (const opt of options) {
      const score = fuzzyScore(opt.text, valStr);
      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }

    return best;
  }

  /**
   * Dispatch synthetic events so JS frameworks detect changes.
   */
  function dispatchEvents(element, eventNames) {
    for (const name of eventNames) {
      const EventClass = name === 'click' ? MouseEvent :
                         name === 'input' ? InputEvent : Event;
      const event = new EventClass(name, { bubbles: true, cancelable: true });
      element.dispatchEvent(event);
    }
  }

  /**
   * Set the value of a native input, bypassing React/Vue controlled component issues.
   */
  function setNativeValue(element, value) {
    const valueSetter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element), 'value'
    )?.set;
    if (valueSetter) {
      valueSetter.call(element, value);
    } else {
      element.value = value;
    }
  }

  /**
   * Random int in range [min, max] inclusive.
   */
  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  // --- Negative/disqualifying keywords to avoid in random selection ---
  const NEGATIVE_PATTERNS = /\bnone\b|\bnot\b|\bnever\b|\bno\b|\bprefer not\b|\bdecline\b|\bn\/a\b|\brefuse\b/i;
  const EXTREME_LOW = /\bvery poor\b|\bterrible\b|\bstrongly disagree\b|\bextremely dissatisfied\b|\bnot at all\b|\b0\b/i;
  const EXTREME_HIGH = /\bstrongly agree\b|\bextremely satisfied\b|\bperfect\b|\b10\b/i;

  /**
   * Pick a random plausible option from a list.
   * Prefers middle-ground options, avoids extremes and negative/disqualifying answers.
   */
  function pickPlausibleOption(options) {
    if (!options || options.length === 0) return null;
    if (options.length === 1) return options[0];

    // Filter out obviously bad options (none, N/A, prefer not to say, etc.)
    let viable = options.filter(o => !NEGATIVE_PATTERNS.test(o.text));
    if (viable.length === 0) viable = options;

    // If it looks like a scale (3+ options in order), prefer middle range
    if (viable.length >= 3) {
      // Score each option: penalize extremes
      const scored = viable.map((opt, i) => {
        let score = 1;
        // Penalize first and last positions (extremes)
        if (i === 0 || i === viable.length - 1) score *= 0.4;
        // Penalize extreme language
        if (EXTREME_LOW.test(opt.text)) score *= 0.2;
        if (EXTREME_HIGH.test(opt.text)) score *= 0.3;
        // Boost middle positions
        const middle = (viable.length - 1) / 2;
        const dist = Math.abs(i - middle) / middle;
        score *= (1.3 - dist * 0.6);
        // Add randomness
        score *= (0.7 + Math.random() * 0.6);
        return { opt, score };
      });

      scored.sort((a, b) => b.score - a.score);
      return scored[0].opt;
    }

    // For 2 options, just pick randomly
    return viable[randInt(0, viable.length - 1)];
  }

  // --- Generic short text answers for open-ended questions ---
  const GENERIC_TEXTS = [
    'No specific preference',
    'Nothing in particular',
    'Not sure',
    'No comment',
    'N/A',
    'None',
    'No'
  ];

  // --- Fill functions: profile-matched ---

  function fillRadio(question, profileValue) {
    const best = findBestOption(question.options, profileValue);
    if (!best) return false;
    clickOption(best);
    return true;
  }

  function fillDropdown(question, profileValue) {
    const best = findBestOption(question.options, profileValue);
    if (!best) return false;
    selectDropdownOption(question.element, best);
    return true;
  }

  function fillText(question, profileValue) {
    const input = question.element;
    if (input.value && input.value.trim()) return false;
    const val = Array.isArray(profileValue) ? profileValue.join(', ') : String(profileValue);
    typeIntoInput(input, val);
    return true;
  }

  function fillCheckbox(question, profileValue) {
    const values = Array.isArray(profileValue) ? profileValue : [profileValue];
    let filled = false;
    for (const val of values) {
      const match = findBestOption(question.options, val);
      if (match && !match.element.checked) {
        clickOption(match);
        filled = true;
      }
    }
    return filled;
  }

  // --- Fill functions: random plausible ---

  function fillRadioRandom(question) {
    const pick = pickPlausibleOption(question.options);
    if (!pick) return false;
    clickOption(pick);
    return true;
  }

  function fillDropdownRandom(question) {
    const pick = pickPlausibleOption(question.options);
    if (!pick) return false;
    selectDropdownOption(question.element, pick);
    return true;
  }

  function fillTextRandom(question) {
    const input = question.element;
    if (input.value && input.value.trim()) return false;
    const text = GENERIC_TEXTS[randInt(0, GENERIC_TEXTS.length - 1)];
    typeIntoInput(input, text);
    return true;
  }

  function fillCheckboxRandom(question) {
    if (!question.options || question.options.length === 0) return false;
    // Pick 1–2 random non-negative options
    let viable = question.options.filter(o => !NEGATIVE_PATTERNS.test(o.text));
    if (viable.length === 0) viable = question.options;
    const count = Math.min(randInt(1, 2), viable.length);
    const shuffled = [...viable].sort(() => Math.random() - 0.5);
    let filled = false;
    for (let i = 0; i < count; i++) {
      if (!shuffled[i].element.checked) {
        clickOption(shuffled[i]);
        filled = true;
      }
    }
    return filled;
  }

  // --- Shared helpers ---

  function clickOption(opt) {
    opt.element.checked = true;
    dispatchEvents(opt.element, ['click', 'input', 'change']);
    const label = opt.element.closest('label') ||
                  (opt.element.id ? document.querySelector(`label[for="${CSS.escape(opt.element.id)}"]`) : null);
    if (label) label.click();
  }

  function selectDropdownOption(select, opt) {
    setNativeValue(select, opt.value);
    const nativeOpt = select.querySelector(`option[value="${CSS.escape(opt.value)}"]`);
    if (nativeOpt) {
      select.selectedIndex = Array.from(select.options).indexOf(nativeOpt);
    }
    dispatchEvents(select, ['input', 'change']);
  }

  function typeIntoInput(input, value) {
    input.focus();
    setNativeValue(input, value);
    dispatchEvents(input, ['input', 'change', 'blur']);
  }

  // --- Public API ---

  /**
   * Fill a question with a known profile value.
   */
  function fillQuestion(question, profileValue) {
    switch (question.type) {
      case 'radio':    return fillRadio(question, profileValue);
      case 'dropdown': return fillDropdown(question, profileValue);
      case 'text':     return fillText(question, profileValue);
      case 'checkbox': return fillCheckbox(question, profileValue);
      default:         return false;
    }
  }

  /**
   * Fill a question with a random plausible answer.
   */
  function fillQuestionRandom(question) {
    switch (question.type) {
      case 'radio':    return fillRadioRandom(question);
      case 'dropdown': return fillDropdownRandom(question);
      case 'text':     return fillTextRandom(question);
      case 'checkbox': return fillCheckboxRandom(question);
      default:         return false;
    }
  }

  return { fillQuestion, fillQuestionRandom, findBestOption, fuzzyScore, normalize, pickPlausibleOption };
})();
