/* eslint-disable no-bitwise */

export const DEFAULT_ENGINE_CONFIG = Object.freeze({
  threshold: 6,
  minDurationSeconds: 8 * 60,
  strongKeywordWeight: 5,
  mediumKeywordWeight: 3,
  weakKeywordWeight: 1,
  suspicionPenalty: 6
});

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function tokenize(text) {
  return normalize(text)
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function containsWholeToken(text, tokens) {
  const words = new Set(tokenize(text));
  return (tokens || []).some((token) => words.has(normalize(token)));
}

function countWholeTokenMatches(text, tokens) {
  const words = new Set(tokenize(text));
  return (tokens || []).reduce((count, token) => {
    return count + (words.has(normalize(token)) ? 1 : 0);
  }, 0);
}

function durationToSeconds(durationText) {
  if (!durationText) return 0;

  const parts = String(durationText)
    .trim()
    .split(":")
    .map((piece) => Number(piece));

  if (parts.some((value) => Number.isNaN(value))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

function isTrustedChannel(channelName, whitelist) {
  const channel = normalize(channelName);
  if (!channel) return false;

  return (whitelist || []).some((entry) => {
    if (typeof entry === "string") {
      return normalize(entry) === channel;
    }

    if (!entry || typeof entry !== "object") return false;
    if (normalize(entry.name) === channel) return true;

    return Array.isArray(entry.aliases)
      ? entry.aliases.some((alias) => normalize(alias) === channel)
      : false;
  });
}

function getChannelTrustScore(channelName, trustedChannels = [], semiTrustedChannels = []) {
  if (isTrustedChannel(channelName, trustedChannels)) return 10;
  if (isTrustedChannel(channelName, semiTrustedChannels)) return 4;
  return 0;
}

function containsSuspiciousCombo(text, suspiciousCombos = []) {
  const words = new Set(tokenize(text));

  return suspiciousCombos.some((combo) => {
    if (!Array.isArray(combo) || combo.length === 0) return false;
    return combo.every((word) => words.has(normalize(word)));
  });
}

function isHardBlocked(input = {}, dictionary = {}) {
  const title = normalize(input.title);
  const description = normalize(input.description);
  const channelName = normalize(input.channelName);

  if (input.isShort) {
    return { blocked: true, reason: "Shorts are hard blocked" };
  }

  const hardBlockedKeywords = dictionary.hardBlockedKeywords || [];
  const hardBlockedChannels = dictionary.hardBlockedChannels || [];

  if (
    containsWholeToken(title, hardBlockedKeywords) ||
    containsWholeToken(description, hardBlockedKeywords)
  ) {
    return { blocked: true, reason: "Hard-blocked keyword detected" };
  }

  if (hardBlockedChannels.some((item) => channelName.includes(normalize(item)))) {
    return { blocked: true, reason: "Hard-blocked channel detected" };
  }

  return { blocked: false, reason: "" };
}

export function scoreEducationalVideo(input, dictionary = {}, config = DEFAULT_ENGINE_CONFIG) {
  const threshold = Number(config.threshold ?? DEFAULT_ENGINE_CONFIG.threshold);
  const minDuration = Number(
    config.minDurationSeconds ?? DEFAULT_ENGINE_CONFIG.minDurationSeconds
  );

  const meta = {
    title: String(input?.title || ""),
    description: String(input?.description || ""),
    channelName: String(input?.channelName || ""),
    durationSeconds: Number(input?.durationSeconds || durationToSeconds(input?.durationText || "")),
    isShort: Boolean(input?.isShort),
    playlistId: normalize(input?.playlistId || "")
  };

  const hardBlock = isHardBlocked(meta, dictionary);
  if (hardBlock.blocked) {
    return {
      score: -999,
      threshold,
      allowed: false,
      reasons: [hardBlock.reason],
      metadata: meta
    };
  }

  const strongTitleKeywords = dictionary.strongTitleKeywords || [];
  const mediumTitleKeywords = dictionary.mediumTitleKeywords || [];
  const weakTitleKeywords = dictionary.weakTitleKeywords || [];

  const strongDescriptionKeywords = dictionary.strongDescriptionKeywords || [];
  const mediumDescriptionKeywords = dictionary.mediumDescriptionKeywords || [];

  const negativeTitle = dictionary.negativeTitle || [];
  const negativeDescription = dictionary.negativeDescription || [];
  const entertainmentChannels = dictionary.entertainmentChannels || [];
  const suspiciousCombos = dictionary.suspiciousCombos || [];

  const playlistWhitelist = (dictionary.playlistWhitelist || []).map((id) => normalize(id));
  const trustedChannels = dictionary.trustedChannels || [];
  const semiTrustedChannels = dictionary.semiTrustedChannels || [];

  let score = 0;
  const reasons = [];

  const channelTrustScore = getChannelTrustScore(
    meta.channelName,
    trustedChannels,
    semiTrustedChannels
  );

  if (channelTrustScore > 0) {
    score += channelTrustScore;
    reasons.push(`+${channelTrustScore} channel trust`);
  }

  const strongTitleCount = countWholeTokenMatches(meta.title, strongTitleKeywords);
  const mediumTitleCount = countWholeTokenMatches(meta.title, mediumTitleKeywords);
  const weakTitleCount = countWholeTokenMatches(meta.title, weakTitleKeywords);

  const strongDescCount = countWholeTokenMatches(meta.description, strongDescriptionKeywords);
  const mediumDescCount = countWholeTokenMatches(meta.description, mediumDescriptionKeywords);

  if (strongTitleCount > 0) {
    const points = strongTitleCount * (config.strongKeywordWeight ?? 5);
    score += points;
    reasons.push(`+${points} strong title keywords`);
  }

  if (mediumTitleCount > 0) {
    const points = mediumTitleCount * (config.mediumKeywordWeight ?? 3);
    score += points;
    reasons.push(`+${points} medium title keywords`);
  }

  if (weakTitleCount > 0) {
    const points = weakTitleCount * (config.weakKeywordWeight ?? 1);
    score += points;
    reasons.push(`+${points} weak title keywords`);
  }

  if (strongDescCount > 0) {
    const points = strongDescCount * 3;
    score += points;
    reasons.push(`+${points} strong description keywords`);
  }

  if (mediumDescCount > 0) {
    const points = mediumDescCount * 2;
    score += points;
    reasons.push(`+${points} medium description keywords`);
  }

  if (meta.durationSeconds >= minDuration) {
    score += 2;
    reasons.push("+2 duration above study threshold");
  } else {
    score -= 2;
    reasons.push("-2 too short for serious study");
  }

  if (meta.playlistId && playlistWhitelist.includes(meta.playlistId)) {
    score += 3;
    reasons.push("+3 approved playlist");
  }

  if (containsWholeToken(meta.title, negativeTitle)) {
    score -= 8;
    reasons.push("-8 negative title keyword");
  }

  if (containsWholeToken(meta.description, negativeDescription)) {
    score -= 5;
    reasons.push("-5 negative description keyword");
  }

  if (
    entertainmentChannels.some((item) =>
      normalize(meta.channelName).includes(normalize(item))
    )
  ) {
    score -= 6;
    reasons.push("-6 entertainment channel");
  }

  if (containsSuspiciousCombo(meta.title, suspiciousCombos)) {
    score -= Number(config.suspicionPenalty ?? 6);
    reasons.push(`-${config.suspicionPenalty ?? 6} suspicious keyword combination`);
  }

  if (channelTrustScore === 0) {
    score -= 2;
    reasons.push("-2 unknown channel");
  }

  return {
    score,
    threshold,
    allowed: score >= threshold,
    reasons,
    metadata: meta
  };
}

export function hashValue(value) {
  const normalized = normalize(value);
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash << 5) - hash + normalized.charCodeAt(i);
    hash |= 0;
  }
  return `${hash}`;
}
