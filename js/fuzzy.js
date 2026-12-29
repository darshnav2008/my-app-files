/**
 * Typo-tolerant Fuzzy Search Engine (zero dependencies).
 * Combines:
 *  - Exact & prefix matching
 *  - Substring & token matching
 *  - Optimal String Alignment (Damerau-Levenshtein) distance for spelling mistakes & swaps
 *    (e.g. "prchi" -> "Parchi", "pachi" -> "Parchi", "aprhci" -> "Parchi", "andrid" -> "Android")
 *  - Subsequence matching (e.g. "pnts" -> "Parchi Notes")
 *  - Character bigram similarity (Dice coefficient) for partial / noisy terms
 */
(function (global) {
  'use strict';

  function normalize(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s._-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function tokenize(str) {
    const n = normalize(str);
    return n ? n.split(/[\s._-]+/).filter(Boolean) : [];
  }

  /**
   * Damerau-Levenshtein (handles insertions, deletions, substitutions, and adjacent transpositions).
   */
  function damerauLevenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    if (Math.abs(m - n) > 4 && Math.min(m, n) < 5) return Math.abs(m - n) + 2;

    const d = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = 0; i <= m; i++) d[i][0] = i;
    for (let j = 0; j <= n; j++) d[0][j] = j;

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        let val = Math.min(
          d[i - 1][j] + 1,
          d[i][j - 1] + 1,
          d[i - 1][j - 1] + cost
        );
        if (
          i > 1 &&
          j > 1 &&
          a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
          a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
        ) {
          val = Math.min(val, d[i - 2][j - 2] + 1);
        }
        d[i][j] = val;
      }
    }
    return d[m][n];
  }

  function bigramDice(a, b) {
    if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
    const counts = new Map();
    for (let i = 0; i < a.length - 1; i++) {
      const bg = a.slice(i, i + 2);
      counts.set(bg, (counts.get(bg) || 0) + 1);
    }
    let matches = 0;
    for (let j = 0; j < b.length - 1; j++) {
      const bg = b.slice(j, j + 2);
      const c = counts.get(bg) || 0;
      if (c > 0) {
        matches++;
        counts.set(bg, c - 1);
      }
    }
    return (2 * matches) / (a.length - 1 + (b.length - 1));
  }

  function isSubsequence(needle, haystack) {
    let i = 0;
    for (let j = 0; j < haystack.length && i < needle.length; j++) {
      if (haystack.charCodeAt(j) === needle.charCodeAt(i)) i++;
    }
    return i === needle.length;
  }

  function maxTyposForLength(len) {
    if (len <= 2) return 0;
    if (len <= 4) return 1;
    if (len <= 7) return 2;
    return 3;
  }

  function scoreTokenAgainstField(qToken, fieldText, fieldTokens, weight) {
    if (!fieldText || !qToken) return { score: 0, exact: false, typoTerm: null };

    // 1. Exact full field match
    if (fieldText === qToken) {
      return { score: 120 * weight, exact: true, typoTerm: null };
    }
    // 2. Prefix match on field or any word
    if (fieldText.startsWith(qToken)) {
      return { score: 95 * weight, exact: true, typoTerm: null };
    }
    for (const word of fieldTokens) {
      if (word === qToken) {
        return { score: 100 * weight, exact: true, typoTerm: null };
      }
      if (word.startsWith(qToken)) {
        return { score: 80 * weight, exact: true, typoTerm: null };
      }
    }
    // 3. Substring match
    const idx = fieldText.indexOf(qToken);
    if (idx !== -1) {
      return { score: 62 * weight, exact: true, typoTerm: null };
    }

    // 4. Typo-tolerant match against every word (and sliding prefix of longer words)
    let best = 0;
    let bestWord = null;
    const maxDist = maxTyposForLength(qToken.length);

    if (maxDist > 0) {
      for (const word of fieldTokens) {
        // Direct word comparison
        const dist = damerauLevenshtein(qToken, word);
        if (dist <= maxDist) {
          const ratio = 1 - dist / Math.max(qToken.length, word.length);
          const candidate = (36 + ratio * 42) * weight;
          if (candidate > best) {
            best = candidate;
            bestWord = word;
          }
        }
        // Prefix comparison for half-typed misspelled words (e.g. "prch" -> "parchi")
        if (word.length > qToken.length && qToken.length >= 3) {
          const prefix = word.slice(0, qToken.length + 1);
          const pDist = damerauLevenshtein(qToken, prefix);
          if (pDist <= maxDist) {
            const ratio = 1 - pDist / prefix.length;
            const candidate = (30 + ratio * 36) * weight;
            if (candidate > best) {
              best = candidate;
              bestWord = word;
            }
          }
        }
        // Bigram similarity fallback for heavier typos
        if (qToken.length >= 3 && word.length >= 3) {
          const dice = bigramDice(qToken, word);
          if (dice >= 0.52) {
            const candidate = dice * 48 * weight;
            if (candidate > best) {
              best = candidate;
              bestWord = word;
            }
          }
        }
      }
    }

    // 5. Subsequence fallback (e.g. "prch" in "parchi")
    if (best === 0 && qToken.length >= 3) {
      for (const word of fieldTokens) {
        if (word.length <= qToken.length * 2.4 && isSubsequence(qToken, word)) {
          const density = qToken.length / word.length;
          const candidate = (18 + density * 28) * weight;
          if (candidate > best) {
            best = candidate;
            bestWord = word;
          }
        }
      }
    }

    return { score: best, exact: false, typoTerm: best > 0 ? bestWord : null };
  }

  /**
   * Search a list of apps with weighted fuzzy scoring.
   * Returns { results: Array<{app, score, matchedTypo}>, suggestion: string|null }.
   */
  function searchApps(apps, rawQuery) {
    const query = normalize(rawQuery);
    if (!query) {
      return {
        results: apps.map((app) => ({ app, score: 1, matchedTypo: false })),
        suggestion: null,
      };
    }

    const qTokens = tokenize(query);
    const scored = [];
    let bestSuggestion = null;
    let bestSuggestionScore = 0;

    for (const app of apps) {
      const platforms = (app.releases || []).map((r) => r.platform).join(' ');
      const platformAliases = (app.releases || [])
        .map((r) => {
          if (r.platform === 'android') return 'android phone mobile apk';
          if (r.platform === 'macos') return 'mac macos apple macbook dmg';
          if (r.platform === 'windows') return 'windows pc win laptop exe msi';
          return '';
        })
        .join(' ');

      const fields = [
        { text: normalize(app.name), tokens: tokenize(app.name), weight: 1.6 },
        { text: normalize((app.keywords || []).join(' ')), tokens: tokenize((app.keywords || []).join(' ')), weight: 1.25 },
        { text: normalize(app.category), tokens: tokenize(app.category), weight: 0.95 },
        { text: normalize(app.tagline), tokens: tokenize(app.tagline), weight: 0.9 },
        { text: normalize(platforms + ' ' + platformAliases), tokens: tokenize(platforms + ' ' + platformAliases), weight: 0.85 },
        { text: normalize(app.description), tokens: tokenize(app.description), weight: 0.55 },
      ];

      let totalScore = 0;
      let matchedCount = 0;
      let hadTypo = false;

      // Full-phrase bonus on app name
      const normName = fields[0].text;
      if (normName === query) {
        totalScore += 200;
      } else if (normName.startsWith(query)) {
        totalScore += 130;
      } else if (normName.includes(query)) {
        totalScore += 80;
      } else if (query.length >= 3) {
        const wholeDist = damerauLevenshtein(query, normName);
        if (wholeDist <= maxTyposForLength(Math.max(query.length, normName.length))) {
          totalScore += 90 - wholeDist * 18;
          hadTypo = true;
          if (totalScore > bestSuggestionScore) {
            bestSuggestionScore = totalScore;
            bestSuggestion = app.name;
          }
        }
      }

      for (const qToken of qTokens) {
        let tokenBest = 0;
        let tokenExact = false;
        let tokenTypoWord = null;

        for (const field of fields) {
          const res = scoreTokenAgainstField(qToken, field.text, field.tokens, field.weight);
          if (res.score > tokenBest) {
            tokenBest = res.score;
            tokenExact = res.exact;
            tokenTypoWord = res.typoTerm;
          }
        }

        if (tokenBest > 0) {
          matchedCount++;
          totalScore += tokenBest;
          if (!tokenExact) {
            hadTypo = true;
            if (tokenTypoWord && totalScore > bestSuggestionScore && qTokens.length === 1) {
              bestSuggestionScore = totalScore;
              bestSuggestion = app.name;
            }
          }
        }
      }

      // Require every token to match OR a strong multi-field score
      const threshold = qTokens.length === 1 ? 18 : 26;
      const allMatched = matchedCount === qTokens.length;
      const mostlyMatched = qTokens.length >= 2 && matchedCount >= Math.ceil(qTokens.length * 0.6);

      if ((allMatched || mostlyMatched) && totalScore >= threshold) {
        if (!allMatched) totalScore *= 0.68;
        scored.push({ app, score: totalScore, matchedTypo: hadTypo });
      }
    }

    scored.sort((a, b) => b.score - a.score);

    // Only show "Did you mean" when query didn't literally match the top app name
    let suggestion = null;
    if (
      scored.length > 0 &&
      scored[0].matchedTypo &&
      normalize(scored[0].app.name) !== query &&
      !normalize(scored[0].app.name).includes(query)
    ) {
      suggestion = bestSuggestion || scored[0].app.name;
    }

    return { results: scored, suggestion };
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function highlightMatch(text, rawQuery) {
    const safe = escapeHtml(text);
    const tokens = tokenize(rawQuery).filter((t) => t.length >= 2);
    if (!tokens.length) return safe;
    const escaped = tokens
      .sort((a, b) => b.length - a.length)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(${escaped.join('|')})`, 'gi');
    return safe.replace(re, '<mark class="search-hl">$1</mark>');
  }

  global.FuzzySearch = {
    searchApps,
    highlightMatch,
    damerauLevenshtein,
    normalize,
    escapeHtml,
  };
})(window);
