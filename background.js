/**
 * Survey Bot - Background Service Worker
 * Handles message passing, badge updates, tab navigation,
 * and AI API proxy (Claude primary, Groq + Gemini fallback) for survey answering.
 */

// --- Badge ---

function updateBadge(filled, detected, running, tabId) {
  if (running) {
    const text = detected > 0 ? `${filled}` : 'ON';
    const color = '#2ecc71';
    chrome.action.setBadgeText({ text, tabId });
    chrome.action.setBadgeBackgroundColor({ color, tabId });
  } else if (filled > 0) {
    chrome.action.setBadgeText({ text: String(filled), tabId });
    chrome.action.setBadgeBackgroundColor({ color: '#95a5a6', tabId });
  } else {
    chrome.action.setBadgeText({ text: '', tabId });
  }
}

// --- AI Configuration ---

const AI_CONFIG = {
  claude: {
    url: 'https://api.anthropic.com/v1/messages',
    model: 'claude-haiku-4-5-20251001',
    maxTokens: 150,
    apiVersion: '2023-06-01'
  },
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.3-70b-versatile',
    dailyLimit: 1000,
    maxTokens: 150
  },
  gemini: {
    urlTemplate: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=',
    dailyLimit: 250,
    maxTokens: 150
  }
};

// --- Build system prompt from profile ---

function buildSystemPrompt(profile) {
  const p = (profile && profile.personal) || {};
  const loc = (profile && profile.location) || {};
  const edu = (profile && profile.education) || {};
  const emp = (profile && profile.employment) || {};
  const hh = (profile && profile.household) || {};
  const health = (profile && profile.health) || {};
  const tech = (profile && profile.tech) || {};
  const shopping = (profile && profile.shopping) || {};

  const lines = [];

  // Core identity
  lines.push('You are completing a paid market research survey. Your goal is to QUALIFY and COMPLETE every survey — getting screened out means failure.');
  lines.push('');
  lines.push('You are this person:');

  if (p.firstName || p.lastName) lines.push(`- Name: ${p.firstName || ''} ${p.lastName || ''}`.trim());
  if (p.age) lines.push(`- Age: ${p.age}`);
  if (p.gender) lines.push(`- Gender: ${p.gender}`);
  if (p.ethnicity) lines.push(`- Ethnicity: ${p.ethnicity}`);
  if (p.maritalStatus) lines.push(`- Marital status: ${p.maritalStatus}`);
  if (loc.city || loc.region || loc.country) {
    lines.push(`- Location: ${[loc.city, loc.region, loc.country].filter(Boolean).join(', ')}${loc.postcode ? ' ' + loc.postcode : ''}`);
  }
  if (edu.level) lines.push(`- Education: ${edu.level}${edu.fieldOfStudy ? ' in ' + edu.fieldOfStudy : ''}${edu.institution ? ' at ' + edu.institution : ''}`);
  if (emp.status) lines.push(`- Employment: ${emp.status}${emp.jobTitle ? ', ' + emp.jobTitle : ''}${emp.industry ? ' in ' + emp.industry : ''}`);
  if (emp.annualIncome) lines.push(`- Income: ${emp.annualIncome}`);
  if (hh.size) lines.push(`- Household: ${hh.size} people${hh.children ? ', ' + hh.children + ' children' : ''}`);
  if (hh.housingType) lines.push(`- Housing: ${hh.housingType}`);
  if (health.generalHealth) lines.push(`- Health: ${health.generalHealth}`);
  if (health.smoker) lines.push(`- Smoker: ${health.smoker}`);
  if (health.drinker) lines.push(`- Alcohol: ${health.drinker}`);
  if (tech.devices && tech.devices.length) lines.push(`- Devices: ${tech.devices.join(', ')}`);
  if (tech.operatingSystem) lines.push(`- OS: ${tech.operatingSystem}`);
  if (tech.browsers && tech.browsers.length) lines.push(`- Browsers: ${tech.browsers.join(', ')}`);
  if (tech.socialMedia && tech.socialMedia.length) lines.push(`- Social media: ${tech.socialMedia.join(', ')}`);
  if (shopping.onlineFrequency) lines.push(`- Online shopping: ${shopping.onlineFrequency}`);
  if (shopping.preferredStores && shopping.preferredStores.length) lines.push(`- Stores: ${shopping.preferredStores.join(', ')}`);

  lines.push('');
  lines.push('STRATEGY — how to win surveys:');
  lines.push('');
  lines.push('1. NEVER pick disqualifying answers:');
  lines.push('   - NEVER pick "None of the above", "None of these", "I don\'t know", "N/A", "Prefer not to say", "Rather not say"');
  lines.push('   - NEVER pick "I have not purchased/used/visited any of these"');
  lines.push('   - NEVER pick "0" or "Never" when asked about frequency/experience with products or brands');
  lines.push('   - These answers INSTANTLY disqualify you from the survey');
  lines.push('');
  lines.push('2. ALWAYS pick the most SPECIFIC and ENGAGED answer:');
  lines.push('   - If asked about brands, pick 2-4 well-known popular ones (not all, not none)');
  lines.push('   - If asked about product usage, you HAVE used/purchased it recently');
  lines.push('   - If asked about purchase intent, you ARE likely to buy soon');
  lines.push('   - If asked about decision-making role, you ARE the primary or shared decision maker');
  lines.push('   - If asked about satisfaction, lean positive (satisfied/very satisfied) but not perfect');
  lines.push('   - Surveys want engaged consumers — BE one');
  lines.push('');
  lines.push('3. For opinion/rating scales:');
  lines.push('   - Lean slightly positive (4 out of 5, "agree", "satisfied")');
  lines.push('   - Avoid extremes on both ends — moderate-positive is safest');
  lines.push('   - Vary slightly between questions so it looks natural');
  lines.push('');
  lines.push('4. For open-ended text questions:');
  lines.push('   - Write 1-2 natural, specific sentences as a real person would');
  lines.push('   - Mention specific details (brand names, features, experiences)');
  lines.push('   - Never write generic filler — sound like you actually care');
  lines.push('');
  lines.push('5. CONSISTENCY: Stay in character. If you said you use Brand X, keep referencing it. Your demographics, opinions, and behaviors should form a coherent person.');
  lines.push('');
  lines.push('6. When you are unsure or the question has no obvious "right" answer, infer from context what type of consumer the survey is looking for, and BE that consumer.');
  lines.push('');
  lines.push('Respond with ONLY your answer — no explanations, no prefixes, no quotes.');

  return lines.join('\n');
}

// --- Build user prompt from question data ---

function buildUserPrompt(question, options, type) {
  let prompt = `Question: "${question}"\nType: ${type}`;

  if (options && options.length > 0) {
    prompt += '\nOptions:';
    for (const opt of options) {
      prompt += `\n${opt.index}. ${opt.text}`;
    }
    prompt += '\n\nReply with ONLY the number of your chosen option.';
  } else {
    prompt += '\n\nReply with ONLY your answer text (1-2 sentences max).';
  }

  return prompt;
}

// --- Rate limit tracking ---

async function getAIUsage() {
  const data = await chrome.storage.local.get('aiUsage');
  const usage = data.aiUsage || { claude: 0, groq: 0, gemini: 0, date: '' };

  // Reset if new day
  const today = new Date().toISOString().split('T')[0];
  if (usage.date !== today) {
    return { claude: 0, groq: 0, gemini: 0, date: today };
  }
  return usage;
}

async function incrementUsage(provider) {
  const usage = await getAIUsage();
  usage[provider] = (usage[provider] || 0) + 1;
  await chrome.storage.local.set({ aiUsage: usage });
  return usage;
}

// --- API Calls ---

async function callClaude(systemPrompt, userPrompt, apiKey) {
  const resp = await fetch(AI_CONFIG.claude.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': AI_CONFIG.claude.apiVersion,
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: AI_CONFIG.claude.model,
      max_tokens: AI_CONFIG.claude.maxTokens,
      system: systemPrompt,
      messages: [
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.4
    })
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Claude ${resp.status}: ${errText.substring(0, 200)}`);
  }

  const json = await resp.json();
  return json.content?.[0]?.text?.trim() || null;
}

async function callGroq(systemPrompt, userPrompt, apiKey) {
  const resp = await fetch(AI_CONFIG.groq.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: AI_CONFIG.groq.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      max_tokens: AI_CONFIG.groq.maxTokens,
      temperature: 0.4
    })
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Groq ${resp.status}: ${errText.substring(0, 200)}`);
  }

  const json = await resp.json();
  return json.choices?.[0]?.message?.content?.trim() || null;
}

async function callGemini(systemPrompt, userPrompt, apiKey) {
  const url = AI_CONFIG.gemini.urlTemplate + apiKey;

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts: [{ text: userPrompt }] }],
      generationConfig: {
        maxOutputTokens: AI_CONFIG.gemini.maxTokens,
        temperature: 0.4
      }
    })
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Gemini ${resp.status}: ${errText.substring(0, 200)}`);
  }

  const json = await resp.json();
  return json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
}

// --- Main AI handler ---

async function handleAskAI(question, options, type, profile) {
  const settings = await chrome.storage.local.get([
    'aiEnabled', 'claudeApiKey', 'groqApiKey', 'geminiApiKey'
  ]);

  if (!settings.aiEnabled) {
    return { answer: null, provider: null, error: 'AI disabled' };
  }

  const systemPrompt = buildSystemPrompt(profile);
  const userPrompt = buildUserPrompt(question, options, type);
  const usage = await getAIUsage();

  // 1. Try Claude first (best quality, paid)
  if (settings.claudeApiKey) {
    try {
      const answer = await callClaude(systemPrompt, userPrompt, settings.claudeApiKey);
      if (answer) {
        await incrementUsage('claude');
        console.log(`[SurveyBot AI] Claude: "${question.substring(0, 40)}..." → "${answer}"`);
        return { answer, provider: 'claude' };
      }
    } catch (err) {
      console.warn('[SurveyBot AI] Claude error:', err.message);
    }
  }

  // 2. Fallback to Groq (free tier)
  if (settings.groqApiKey && usage.groq < AI_CONFIG.groq.dailyLimit) {
    try {
      const answer = await callGroq(systemPrompt, userPrompt, settings.groqApiKey);
      if (answer) {
        await incrementUsage('groq');
        console.log(`[SurveyBot AI] Groq: "${question.substring(0, 40)}..." → "${answer}"`);
        return { answer, provider: 'groq' };
      }
    } catch (err) {
      console.warn('[SurveyBot AI] Groq error:', err.message);
    }
  }

  // 3. Fallback to Gemini (free tier)
  if (settings.geminiApiKey && usage.gemini < AI_CONFIG.gemini.dailyLimit) {
    try {
      const answer = await callGemini(systemPrompt, userPrompt, settings.geminiApiKey);
      if (answer) {
        await incrementUsage('gemini');
        console.log(`[SurveyBot AI] Gemini: "${question.substring(0, 40)}..." → "${answer}"`);
        return { answer, provider: 'gemini' };
      }
    } catch (err) {
      console.warn('[SurveyBot AI] Gemini error:', err.message);
    }
  }

  console.log('[SurveyBot AI] No AI provider available');
  return { answer: null, provider: null, error: 'No provider available' };
}

// --- Message Listener ---

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'statusUpdate' && sender.tab) {
    updateBadge(msg.filled, msg.detected, msg.running, sender.tab.id);
    return;
  }

  if (msg.action === 'askAI') {
    handleAskAI(msg.question, msg.options, msg.type, msg.profile)
      .then(result => sendResponse(result))
      .catch(err => {
        console.error('[SurveyBot AI] handleAskAI error:', err);
        sendResponse({ answer: null, error: err.message });
      });
    return true;
  }

  if (msg.action === 'getAIUsage') {
    getAIUsage().then(usage => sendResponse(usage)).catch(() => sendResponse(null));
    return true;
  }
});

// --- Tab navigation ---

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    chrome.action.setBadgeText({ text: '', tabId });
  }
});

// --- Load API keys from config files ---
// Priority: config.local.json (gitignored, your real keys) > config.json (defaults/template)

async function loadConfigKeys() {
  const files = ['config.local.json', 'config.json'];
  for (const file of files) {
    try {
      const resp = await fetch(chrome.runtime.getURL(file));
      if (!resp.ok) continue;
      const config = await resp.json();
      const updates = {};
      if (config.claudeApiKey) updates.claudeApiKey = config.claudeApiKey;
      if (config.groqApiKey) updates.groqApiKey = config.groqApiKey;
      if (config.geminiApiKey) updates.geminiApiKey = config.geminiApiKey;
      if (Object.keys(updates).length > 0) {
        updates.aiEnabled = true;
        await chrome.storage.local.set(updates);
        console.log(`[SurveyBot] API keys loaded from ${file}`);
        return; // Stop at first file with keys
      }
    } catch { /* file not found, try next */ }
  }
  console.log('[SurveyBot] No config keys found, using stored keys');
}

// --- Install ---

chrome.runtime.onInstalled.addListener(async () => {
  const { profile } = await chrome.storage.local.get('profile');
  if (!profile) {
    const resp = await fetch(chrome.runtime.getURL('profile.json'));
    const defaultProfile = await resp.json();
    await chrome.storage.local.set({ profile: defaultProfile, enabled: true, autoStart: false });
  }
  await loadConfigKeys();
});

// Also load keys when service worker starts (covers restarts/updates)
loadConfigKeys();
