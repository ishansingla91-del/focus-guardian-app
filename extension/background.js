/**
 * Focus Guardian - Background Engine v2.0
 * Features: DNR Management, Session Tracking, and Violation Handling
 */

const BLOCKED_DOMAINS = [
  "instagram.com", "facebook.com", "reddit.com", "x.com", 
  "twitter.com", "tiktok.com", "twitch.tv", "discord.com", 
  "netflix.com", "primevideo.com"
];

// 1. HARD ENFORCEMENT ON INSTALL
chrome.runtime.onInstalled.addListener(async (details) => {
  console.log("Focus Guardian: Core Engine Active");

  // Ensure declarativeNetRequest rules from rules.json are active
  const existingRules = await chrome.declarativeNetRequest.getEnabledRulesets();
  if (!existingRules.includes("focus_blocking_rules")) {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: ["focus_blocking_rules"]
    });
  }

  // Initialize blocking stats and session data
  chrome.storage.local.set({
    stats: { blocksCount: 0, startTime: Date.now() },
    settings: { strictMode: true }
  });

  if (details.reason === "install") {
    chrome.tabs.create({ url: "https://www.youtube.com" });
  }
});

// 2. DYNAMIC TAB MONITORING (The "Second Layer")
// DNR handles the request, but this handles the active navigation behavior
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    const url = new URL(changeInfo.url);
    const hostname = url.hostname.replace('www.', '');

    if (BLOCKED_DOMAINS.includes(hostname)) {
      incrementBlockCount();
      chrome.tabs.update(tabId, { 
        url: chrome.runtime.getURL(`block.html?source=${hostname}&reason=distraction`) 
      });
    }
  }
});

// 3. INTERNAL COMMUNICATIONS (The Violation Bridge)
// Listens for signals from youtube-filter.js
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "VIOLATION_DETECTED") {
    handleViolation(sender.tab.id, message.reason);
  }
  
  if (message.type === "GET_STATS") {
    chrome.storage.local.get("stats", (data) => sendResponse(data.stats));
    return true; // Keep channel open for async response
  }
});

// 4. POWERFUL UTILITIES
async function incrementBlockCount() {
  const data = await chrome.storage.local.get("stats");
  const stats = data.stats || { blocksCount: 0 };
  stats.blocksCount++;
  chrome.storage.local.set({ stats });
}

function handleViolation(tabId, reason) {
  // Trigger a system notification for psychological impact
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon-128.png",
    title: "Focus Interrupted!",
    message: `You were redirected because: ${reason}`,
    priority: 2
  });

  // Force redirect the violating tab
  chrome.tabs.update(tabId, { 
    url: chrome.runtime.getURL(`block.html?reason=${reason}`) 
  });
}

// 5. ALARM SYSTEM (Anti-Bypass)
// Checks every minute if the DNR rules are still active
chrome.alarms.create("checkRules", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "checkRules") {
    chrome.declarativeNetRequest.getEnabledRulesets((rulesets) => {
      if (!rulesets.includes("focus_blocking_rules")) {
        chrome.declarativeNetRequest.updateEnabledRulesets({
          enableRulesetIds: ["focus_blocking_rules"]
        });
      }
    });
  }
});
