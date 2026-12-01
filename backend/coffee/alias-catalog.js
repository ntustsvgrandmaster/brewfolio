const catalog = require('./aliases.json');

// Vocabulary resolution is shared by the MCP search planner; it never runs SQL.
// Exact terms only: an unknown qualifier must never be discarded to get a hit.
function normalizeText(input, { collapseWhitespace = true } = {}) {
  if (typeof input !== 'string') throw new TypeError('Alias input must be a string');
  const text = input.normalize('NFKC').normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC')
    .toLowerCase();
  return collapseWhitespace ? text.trim().replace(/\s+/gu, ' ') : text;
}
function normalizeAlias(input) {
  if (typeof input !== 'string') throw new TypeError('Alias input must be a string');
  if (input.length > 1024) throw new RangeError('Alias input is too long');
  return normalizeText(input);
}

const categories = new Set(catalog.entries.map(entry => entry.category));
const byId = new Map(catalog.entries.map(entry => [entry.id, entry]));
const byTerm = new Map();
for (const entry of catalog.entries) {
  for (const name of [entry.canonical, ...entry.aliases]) {
    const term = normalizeAlias(name);
    if (!byTerm.has(term)) byTerm.set(term, new Set());
    byTerm.get(term).add(entry.id);
  }
}
function describe(id) {
  const entry = byId.get(id);
  return { id: entry.id, category: entry.category, canonical: entry.canonical,
    field: entry.field ?? null, related_ids: [...entry.related_ids],
    ...(entry.value === undefined ? {} : { value: entry.value }) };
}

function resolveAlias(input, { category } = {}) {
  const normalized = normalizeAlias(input);
  if (category !== undefined && !categories.has(category)) throw new RangeError('Unknown alias category');
  const ambiguity = catalog.ambiguous_terms.find(item => normalizeAlias(item.term) === normalized &&
    (category === undefined || item.category === category ||
      (item.category === null && item.candidate_ids.length === 0)));
  if (ambiguity) {
    return { input, normalized, status: 'ambiguous', matches: [],
      candidates: ambiguity.candidate_ids.map(describe), reason: ambiguity.reason };
  }
  const compound = catalog.compound_aliases.find(item => normalizeAlias(item.term) === normalized);
  if (compound) {
    const targets = compound.expands_to.map(describe);
    // A scoped lookup cannot silently discard a dimension or apply another
    // category. Return the complete requirement for the caller to handle.
    if (category !== undefined && targets.some(target => target.category !== category)) {
      return { input, normalized, status: 'requires_multiple_categories', matches: [], candidates: [],
        combination: compound.combination, required_expansions: targets,
        reason: '此複合別名需同時保留多個分類，不能直接套用於單一分類。' };
    }
    return { input, normalized, status: 'matched', matches: targets, candidates: [],
      combination: compound.combination,
      applied_expansions: [{ input, expands_to: [...compound.expands_to] }] };
  }
  const ids = [...(byTerm.get(normalized) || [])]
    .filter(id => category === undefined || byId.get(id).category === category);
  if (ids.length > 1) {
    return { input, normalized, status: 'ambiguous', matches: [], candidates: ids.map(describe) };
  }
  return { input, normalized, status: ids.length ? 'matched' : 'unknown',
    matches: ids.map(describe), candidates: [] };
}

// Only call this for a field explicitly designated as a compound label.
// '/', '+', 'x' and '×' remain part of names; empty components are errors.
function splitAliasLabels(input) {
  normalizeAlias(input);
  const separators = new Set(catalog.compound_labels.separators);
  const parts = [''];
  for (const char of input) {
    if (separators.has(char)) parts.push('');
    else parts[parts.length - 1] += char;
  }
  const trimmed = parts.map(part => part.trim());
  if (trimmed.some(part => !part)) throw new RangeError('Compound labels must not have empty components');
  return trimmed;
}

function resolveAliasLabels(input, options) {
  return { input, parts: splitAliasLabels(input).map(part => resolveAlias(part, options)) };
}

module.exports = { normalizeText, normalizeAlias, resolveAlias, splitAliasLabels, resolveAliasLabels };
