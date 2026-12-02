const catalog = require('./aliases.json');
const { normalizeAlias, normalizeText, resolveAlias } = require('./alias-catalog');

const scopes = {
  bean_name: ['bean_variety', 'origin_country', 'origin_region', 'bean_type'],
  dripper_name: ['dripper_name', 'brewer_name', 'equipment_brand'],
  dripper_material: ['dripper_material'], process: ['processing'], roast_level: ['roast_level'],
};
const entries = new Map(catalog.entries.map(entry => [entry.id, entry]));
const names = entry => [entry.canonical, ...entry.aliases];
function unique(values) {
  const seen = new Set();
  return values.filter(value => {
    const key = normalizeAlias(value);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

function expand(entry, input, protectLabels = true) {
  // Keep catalog spellings first: a query with repeated spaces must not replace
  // the normal catalog spelling when normalized-equivalent terms are deduped.
  const terms = unique([...names(entry), input]);
  // Known longer labels are distinct concepts: e.g. Pink Bourbon, SWITCH,
  // MUGEN x SWITCH and anaerobic natural must not become their shorter labels.
  const exclusions = protectLabels ? catalog.entries.filter(other => other.id !== entry.id &&
    other.category === entry.category && names(other).some(label => names(entry).some(term =>
      normalizeAlias(label) !== normalizeAlias(term) && normalizeAlias(label).includes(normalizeAlias(term))))) : [];
  return { expanded: true, concept_id: entry.id, terms, excluded_terms: unique(exclusions.flatMap(names)) };
}

function planSearch(filters) {
  const effective = { ...filters }, text = {};
  const applied_expansions = [], resolved_terms = [], ambiguous_terms = [], unknown_terms = [], literal_fields = [];
  const fields = { ...scopes, ...(filters.notes_category ?
    { notes_query: [filters.notes_category === 'auto' ? undefined : filters.notes_category] } : {}) };
  if (filters.notes_query !== undefined && !filters.notes_category) {
    text.notes_query = { expanded: false, terms: [filters.notes_query], excluded_terms: [] };
    literal_fields.push('notes_query');
  }
  for (const [field, categories] of Object.entries(fields)) {
    const plural = field === 'process' ? 'processes' : field === 'roast_level' ? 'roast_levels' : null;
    const sourceField = plural && filters[plural] ? plural : field;
    const inputs = plural && filters[plural] ? filters[plural] : filters[field] === undefined ? [] : [filters[field]];
    const alternatives = [];
    for (const input of inputs) {
      const index = alternatives.length;
      const setSpec = spec => { alternatives[index] = spec; text[field] = spec; };
      setSpec({ expanded: false, terms: [input], excluded_terms: [] });
      const idEntry = entries.get(input);
      const typedId = idEntry || ['process.', 'roast.'].some(prefix => input.startsWith(prefix));
      if (typedId && (!idEntry || !categories.some(category => category === undefined || category === idEntry.category) || filters.alias_mode === 'literal')) {
        ambiguous_terms.push({ field: sourceField, input, candidates: [],
          reason: '概念 ID 不存在、分類不符，或與 literal 模式衝突；請使用有效 ID 與 expand 模式。' });
        continue;
      }
      if (filters.alias_mode === 'literal') { literal_fields.push(sourceField); continue; }
      const resolved = idEntry ? [{status:'matched',matches:[idEntry]}] :
        categories.map(category => resolveAlias(input, { category }));
      const ambiguity = resolved.find(result => result.status === 'ambiguous');
      if (ambiguity) {
        ambiguous_terms.push({ field: sourceField, input, candidates: ambiguity.candidates, reason: ambiguity.reason ?? '請指定要查詢的概念。' });
        continue;
      }
      const compound = resolved.find(result => result.status === 'requires_multiple_categories');
      if (compound) {
        // The only supported cross-field expansion uses temperature + notes
        // evidence. It never creates a fictitious drink_form database column.
        if (field === 'notes_query' && filters.notes_category === 'drink_form' &&
            compound.required_expansions.every(target => ['drink_type', 'drink_form'].includes(target.category))) {
          const temperature = compound.required_expansions.find(target => target.category === 'drink_type');
          const form = compound.required_expansions.find(target => target.category === 'drink_form');
          if (temperature && form && (!filters.drink_type || filters.drink_type === temperature.value)) {
            effective.drink_type = temperature.value;
            setSpec(expand(entries.get(form.id), input, false));
            applied_expansions.push({ field, input, matched: temperature.id, target_field: 'drink_type', value: temperature.value });
            applied_expansions.push({ field, input, matched: form.id, target_field: field,
              terms: text[field].terms, excluded_terms: [], evidence: 'literal_notes_only' });
            resolved_terms.push({field: sourceField,input,id:temperature.id,canonical:temperature.canonical,via:'compound'},
              {field: sourceField,input,id:form.id,canonical:form.canonical,via:'compound'});
            continue;
          }
        }
        ambiguous_terms.push({ field: sourceField, input, candidates: compound.required_expansions,
          reason: '此詞需要多個分類，或與指定冷熱條件衝突；請分別指定條件。' });
        continue;
      }
      const matches = resolved.flatMap(result => result.matches);
      if (matches.length > 1) {
        ambiguous_terms.push({ field: sourceField, input, candidates: matches, reason: '此詞對應多個概念，請釐清分類。' });
      } else if (matches.length === 1) {
        const entry = entries.get(matches[0].id);
        setSpec(expand(entry, idEntry ? entry.canonical : input, field !== 'notes_query'));
        resolved_terms.push({field:sourceField,input,id:entry.id,canonical:entry.canonical,via:idEntry?'id':'alias'});
        applied_expansions.push({ field: sourceField, input, matched: entry.id, target_field: field,
          terms: text[field].terms, excluded_terms: text[field].excluded_terms,
          ...(field === 'notes_query' ? { evidence: 'literal_notes_only' } : {}) });
      } else unknown_terms.push({ field: sourceField, input, action: 'literal_search' });
    }
    if (alternatives.length) text[field] = alternatives.length === 1 ? alternatives[0] : {alternatives};
  }
  // Nothing has actually been applied if clarification prevented the query.
  const ready = ambiguous_terms.length === 0;
  return { filters: effective, text, ready, metadata: {
    catalog_version: catalog.catalog_version, catalog_schema_version: catalog.schema_version,
    query_executed: ready, search_status: ready ? 'ready' : 'needs_clarification',
    applied_expansions: ready ? applied_expansions : [], resolved_terms, ambiguous_terms, unknown_terms,
    literal_fields: [...new Set(literal_fields)],
    notes_evidence_caveat: filters.notes_category ? 'Notes matches are literal textual evidence, including negations; they do not establish drink classification, preference or exhaustive coverage.' : null,
  } };
}

function matchesText(value, spec) {
  if (!spec) return true;
  if (spec.alternatives) return spec.alternatives.some(part => matchesText(value, part));
  const normalize = spec.expanded ? text => normalizeText(text, { collapseWhitespace: false }) : text => text.toLowerCase();
  const text = normalize(value || '');
  return spec.terms.some(term => text.includes(normalize(term))) &&
    !spec.excluded_terms.some(term => text.includes(normalize(term)));
}

module.exports = { planSearch, matchesText };
