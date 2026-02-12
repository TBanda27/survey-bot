/**
 * Survey Question Matcher
 * Maps detected question text to profile fields using keyword patterns.
 */
const SurveyMatcher = (() => {
  // Each entry: [regex pattern, profile path, priority (higher = more specific)]
  const KEYWORD_MAP = [
    // Personal
    [/\b(first\s*name|given\s*name|forename)\b/i, 'personal.firstName', 10],
    [/\b(last\s*name|surname|family\s*name)\b/i, 'personal.lastName', 10],
    [/\b(full\s*name|your\s*name)\b/i, 'personal.firstName', 5],
    [/\b(gender|male|female|sex|man or woman|identify)\b/i, 'personal.gender', 8],
    [/\b(how\s*old|your\s*age|age\s*group|what\s*age|age\s*range|years\s*old)\b/i, 'personal.age', 9],
    [/\b(date\s*of\s*birth|birth\s*date|dob|born|birthday)\b/i, 'personal.dob', 10],
    [/\b(ethnic|ethnicity|race|racial|heritage|background)\b/i, 'personal.ethnicity', 8],
    [/\b(married|marital|relationship\s*status|single|divorced|spouse|partner)\b/i, 'personal.maritalStatus', 8],

    // Location
    [/\b(country|nation|which\s*country|live\s*in|reside|residence\s*country)\b/i, 'location.country', 7],
    [/\b(city|town|municipality|metro)\b/i, 'location.city', 8],
    [/\b(postcode|zip\s*code|postal\s*code|zip)\b/i, 'location.postcode', 10],
    [/\b(state|region|province|territory|county)\b/i, 'location.region', 7],

    // Education
    [/\b(education|degree|school|university|college|academic|highest\s*level|qualification)\b/i, 'education.level', 7],
    [/\b(field\s*of\s*study|major|subject|discipline|area\s*of\s*study)\b/i, 'education.fieldOfStudy', 9],
    [/\b(institution|school\s*name|university\s*name|college\s*name|where.*study|where.*attend)\b/i, 'education.institution', 9],

    // Employment
    [/\b(employ|job|work\s*status|occupation|labor|employment\s*status|working)\b/i, 'employment.status', 6],
    [/\b(industry|sector|field\s*of\s*work|business\s*type)\b/i, 'employment.industry', 8],
    [/\b(job\s*title|position|role|what\s*do\s*you\s*do|occupation|profession)\b/i, 'employment.jobTitle', 8],
    [/\b(income|salary|earn|household\s*income|annual\s*income|pay|wage|compensation)\b/i, 'employment.annualIncome', 8],

    // Household
    [/\b(household\s*size|people\s*in.*home|family\s*size|how\s*many.*live|members.*household)\b/i, 'household.size', 9],
    [/\b(children|kids|child|minors|dependents|offspring)\b/i, 'household.children', 7],
    [/\b(children.*age|kids.*age|age.*children|age.*kids|how\s*old.*child)\b/i, 'household.childrenAges', 9],
    [/\b(own\s*or\s*rent|housing|home\s*ownership|rent|homeowner|dwelling|live\s*in.*house)\b/i, 'household.housingType', 8],

    // Tech
    [/\b(device|gadget|phone|tablet|laptop|computer|tech.*use|electronics)\b/i, 'tech.devices', 6],
    [/\b(operating\s*system|os|windows|mac|linux)\b/i, 'tech.operatingSystem', 8],
    [/\b(browser|chrome|firefox|safari|edge|internet\s*browser)\b/i, 'tech.browsers', 8],
    [/\b(social\s*media|facebook|instagram|twitter|tiktok|snapchat|social\s*network)\b/i, 'tech.socialMedia', 7],

    // Shopping
    [/\b(shop.*online|online.*shop|e-?commerce|internet.*shop|how\s*often.*shop|purchase.*online)\b/i, 'shopping.onlineFrequency', 8],
    [/\b(store|retailer|where.*shop|favorite.*store|preferred.*store|brand)\b/i, 'shopping.preferredStores', 7],

    // Health
    [/\b(general\s*health|overall\s*health|health\s*status|how.*health|rate.*health|describe.*health)\b/i, 'health.generalHealth', 9],
    [/\b(exercise|physical\s*activity|workout|gym|fitness|active)\b/i, 'health.exerciseFrequency', 8],
    [/\b(smok|cigarette|tobacco|nicotine|vape)\b/i, 'health.smoker', 9],
    [/\b(drink|alcohol|beer|wine|liquor|beverage)\b/i, 'health.drinker', 7],
  ];

  /**
   * Match a question's text to a profile field.
   * Returns { profilePath, confidence } or null.
   */
  function matchQuestion(questionText) {
    if (!questionText || questionText.length < 3) return null;

    const normalized = questionText.toLowerCase().trim();
    let bestMatch = null;
    let bestPriority = -1;

    for (const [pattern, profilePath, priority] of KEYWORD_MAP) {
      if (pattern.test(normalized) && priority > bestPriority) {
        bestMatch = { profilePath, confidence: priority / 10 };
        bestPriority = priority;
      }
    }

    return bestMatch;
  }

  /**
   * Get the profile value for a dotted path (e.g. "personal.gender").
   */
  function getProfileValue(profile, path) {
    return path.split('.').reduce((obj, key) => obj && obj[key], profile);
  }

  /**
   * Match and resolve a question against the profile.
   * Returns { profilePath, profileValue, confidence } or null.
   */
  function matchAndResolve(questionText, profile) {
    const match = matchQuestion(questionText);
    if (!match) return null;

    const value = getProfileValue(profile, match.profilePath);
    if (value === undefined || value === null || value === '' ||
        (Array.isArray(value) && value.length === 0)) {
      return null;
    }

    return {
      profilePath: match.profilePath,
      profileValue: value,
      confidence: match.confidence
    };
  }

  return { matchQuestion, matchAndResolve, getProfileValue };
})();
