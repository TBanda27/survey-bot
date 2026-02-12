const ARRAY_FIELDS = [
  'tech.devices', 'tech.browsers', 'tech.socialMedia',
  'shopping.preferredStores'
];

document.addEventListener('DOMContentLoaded', () => {
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const autoStartToggle = document.getElementById('autoStartToggle');
  const saveBtn = document.getElementById('saveBtn');
  const resetBtn = document.getElementById('resetBtn');
  const status = document.getElementById('status');
  const stats = document.getElementById('stats');
  const poStats = document.getElementById('poStats');
  const poCompleted = document.getElementById('poCompleted');
  const poDQ = document.getElementById('poDQ');
  const poAttempted = document.getElementById('poAttempted');

  const aiEnabledToggle = document.getElementById('aiEnabledToggle');
  const claudeApiKeyInput = document.getElementById('claudeApiKey');
  const groqApiKeyInput = document.getElementById('groqApiKey');
  const geminiApiKeyInput = document.getElementById('geminiApiKey');
  const saveAIBtn = document.getElementById('saveAIBtn');
  const claudeUsageEl = document.getElementById('claudeUsage');
  const groqUsageEl = document.getElementById('groqUsage');
  const geminiUsageEl = document.getElementById('geminiUsage');

  let isPO = false; // Is current tab PrimeOpinion?

  // Detect if current tab is PrimeOpinion
  function detectPrimeOpinion(callback) {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (!tab) return callback(false);
      isPO = tab.url && tab.url.includes('app.primeopinion.com');
      callback(isPO);
    }).catch(() => callback(false));
  }

  detectPrimeOpinion(() => {});

  // Load saved state (non-blocking)
  chrome.storage.local.get(['profile', 'autoStart']).then(data => {
    autoStartToggle.checked = !!data.autoStart;
    if (data.profile) populateForm(data.profile);
  }).catch(() => {});

  // Poll status from content script
  setInterval(pollStatus, 1500);
  pollStatus();

  // Start bot
  startBtn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (!tab) return;
      chrome.storage.local.set({ enabled: true });

      const action = isPO ? 'startPrimeOpinion' : 'startBot';
      const scripts = isPO
        ? ['content/detector.js', 'content/matcher.js', 'content/filler.js', 'content/ai-answerer.js', 'content/main.js', 'content/primeopinion.js']
        : ['content/detector.js', 'content/matcher.js', 'content/filler.js', 'content/ai-answerer.js', 'content/main.js'];

      chrome.tabs.sendMessage(tab.id, { action }).catch(() => {
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: scripts
        }).then(() => {
          setTimeout(() => {
            chrome.tabs.sendMessage(tab.id, { action }).catch(() => {
              showStatus('Could not reach page');
            });
          }, 500);
        }).catch(() => showStatus('Cannot inject into this page'));
      });

      startBtn.style.display = 'none';
      stopBtn.style.display = '';
      showStatus(isPO ? 'PrimeOpinion cycling started!' : 'Bot started!');
    });
  });

  // Stop bot
  stopBtn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (!tab) return;
      chrome.tabs.sendMessage(tab.id, { action: 'stopBot' }).catch(() => {});
      stopBtn.style.display = 'none';
      startBtn.style.display = '';
      showStatus('Bot stopped');
    });
  });

  // Auto-start toggle
  autoStartToggle.addEventListener('change', () => {
    chrome.storage.local.set({ autoStart: autoStartToggle.checked });
  });

  // Save profile
  saveBtn.addEventListener('click', () => {
    try {
      const profileData = collectForm();
      chrome.storage.local.set({ profile: profileData }).then(() => {
        showStatus('Profile saved!');
      }).catch(err => {
        showStatus('Save failed: ' + err.message);
        console.error('Save error:', err);
      });
    } catch (err) {
      showStatus('Error: ' + err.message);
      console.error('Collect error:', err);
    }
  });

  // Reset profile
  resetBtn.addEventListener('click', () => {
    if (!confirm('Reset all profile data?')) return;
    fetch(chrome.runtime.getURL('profile.json'))
      .then(resp => resp.json())
      .then(defaultProfile => {
        chrome.storage.local.set({ profile: defaultProfile });
        populateForm(defaultProfile);
        showStatus('Profile reset');
      })
      .catch(err => showStatus('Reset failed: ' + err.message));
  });

  // --- AI Settings ---

  // Load AI settings
  chrome.storage.local.get(['aiEnabled', 'claudeApiKey', 'groqApiKey', 'geminiApiKey']).then(data => {
    aiEnabledToggle.checked = data.aiEnabled !== false;
    if (data.claudeApiKey) claudeApiKeyInput.value = data.claudeApiKey;
    if (data.groqApiKey) groqApiKeyInput.value = data.groqApiKey;
    if (data.geminiApiKey) geminiApiKeyInput.value = data.geminiApiKey;
  }).catch(() => {});

  // Save AI keys
  saveAIBtn.addEventListener('click', () => {
    chrome.storage.local.set({
      aiEnabled: aiEnabledToggle.checked,
      claudeApiKey: claudeApiKeyInput.value.trim(),
      groqApiKey: groqApiKeyInput.value.trim(),
      geminiApiKey: geminiApiKeyInput.value.trim()
    }).then(() => {
      showStatus('AI settings saved!');
    }).catch(err => {
      showStatus('AI save failed: ' + err.message);
    });
  });

  // AI toggle
  aiEnabledToggle.addEventListener('change', () => {
    chrome.storage.local.set({ aiEnabled: aiEnabledToggle.checked });
  });

  // Poll AI usage
  function pollAIUsage() {
    chrome.runtime.sendMessage({ action: 'getAIUsage' }, (usage) => {
      if (chrome.runtime.lastError || !usage) return;
      claudeUsageEl.textContent = `Claude: ${usage.claude || 0}`;
      groqUsageEl.textContent = `Groq: ${usage.groq || 0}/1000`;
      geminiUsageEl.textContent = `Gemini: ${usage.gemini || 0}/250`;
    });
  }
  setInterval(pollAIUsage, 5000);
  pollAIUsage();

  // Poll content script for live status
  function pollStatus() {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (!tab) return;

      // Update isPO on each poll
      isPO = tab.url && tab.url.includes('app.primeopinion.com');

      chrome.tabs.sendMessage(tab.id, { action: 'getStatus' }).then(resp => {
        if (!resp) return;

        if (resp.primeOpinion) {
          // PrimeOpinion-specific status
          poStats.style.display = '';
          poCompleted.textContent = resp.completed || 0;
          poDQ.textContent = resp.disqualified || 0;
          poAttempted.textContent = resp.attempted || 0;

          if (resp.running) {
            startBtn.style.display = 'none';
            stopBtn.style.display = '';
            stats.textContent = `State: ${resp.state || 'running'}`;
          } else {
            stopBtn.style.display = 'none';
            startBtn.style.display = '';
            stats.textContent = resp.attempted > 0 ? 'Cycle complete' : '';
          }
        } else {
          // Generic survey bot status
          poStats.style.display = 'none';

          if (resp.running) {
            startBtn.style.display = 'none';
            stopBtn.style.display = '';
            stats.textContent = `Filled: ${resp.filled} | Detected: ${resp.detected}`;
          } else {
            stopBtn.style.display = 'none';
            startBtn.style.display = '';
            if (resp.filled > 0) {
              stats.textContent = `Last run: ${resp.filled} filled / ${resp.detected} detected`;
            }
          }
        }
      }).catch(() => {
        poStats.style.display = 'none';
      });
    }).catch(() => {});
  }

  function showStatus(msg) {
    status.textContent = msg;
    setTimeout(() => { status.textContent = ''; }, 4000);
  }

  function populateForm(profile) {
    document.querySelectorAll('[data-field]').forEach(el => {
      const value = getNestedValue(profile, el.dataset.field);
      if (value === undefined || value === null) return;
      if (ARRAY_FIELDS.includes(el.dataset.field)) {
        el.value = Array.isArray(value) ? value.join(', ') : value;
      } else {
        el.value = value;
      }
    });
  }

  function collectForm() {
    const profile = {};
    document.querySelectorAll('[data-field]').forEach(el => {
      const path = el.dataset.field;
      let value = el.value.trim();
      if (ARRAY_FIELDS.includes(path)) {
        value = value ? value.split(',').map(s => s.trim()).filter(Boolean) : [];
      }
      setNestedValue(profile, path, value);
    });
    return profile;
  }

  function getNestedValue(obj, path) {
    return path.split('.').reduce((o, k) => o && o[k], obj);
  }

  function setNestedValue(obj, path, value) {
    const keys = path.split('.');
    let current = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (!current[keys[i]]) current[keys[i]] = {};
      current = current[keys[i]];
    }
    current[keys[keys.length - 1]] = value;
  }
});
