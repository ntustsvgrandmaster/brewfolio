const { z } = require('zod');
const { planSearch, matchesText } = require('./search-aliases');
const id = z.number().int().min(1).max(2147483647);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, 'Use a real calendar date in YYYY-MM-DD format');
const searchSchema = z.object({
  bean_id: id.optional().describe('Exact bean master ID; never inferred from snapshot names.'),
  bean_name: z.string().trim().min(1).max(100).optional().describe('Partial master bean name. Whole known coffee terms expand to aliases; unknown or qualified phrases stay literal. Never parses a free-text sentence.'),
  process: z.string().trim().min(1).max(50).optional().describe('Bean master processing label; whole known terms expand to aliases, independently of roast_level.'),
  roast_level: z.string().trim().min(1).max(50).optional().describe('Bean master roast label; City/French and intermediate roast labels are not converted to a universal roast scale.'),
  dripper_id: id.optional().describe('Exact saved dripper ID belonging to the current user. Combine filters with AND.'),
  dripper_name: z.string().trim().min(1).max(100).optional().describe('Saved dripper name; whole known terms expand to aliases while protecting distinct longer labels, e.g. SWITCH versus MUGEN x SWITCH. May match several saved IDs.'),
  dripper_material: z.string().trim().min(1).max(50).optional().describe('Saved material label with scoped aliases, e.g. ceramic/陶瓷. Never inferred from model name.'),
  drink_type: z.enum(['H', 'I']).optional().describe('H hot or I iced; omit for both. Not a brewing-device category.'),
  available_only: z.boolean().default(false).describe('Set true for currently available beans; excludes finished and unlinked records. Default false permits historical review.'),
  starred: z.boolean().optional().describe('true selects explicitly starred records; false means unmarked, not disliked.'),
  min_aroma: z.number().int().min(1).max(5).optional().describe('Explicit sensory-intensity threshold, not overall quality.'),
  notes_query: z.string().trim().min(1).max(200).optional().describe('Literal notes substring by default. Explicit notes_category enables scoped lexical aliases only, not semantic search or preference inference.'),
  notes_category: z.enum(['sensory', 'drink_form', 'brew_method', 'auto']).optional().describe('Opt-in alias scope for notes_query. auto checks a whole term across the catalog and returns ambiguity candidates, e.g. Honey. drink_form is notes evidence only, not a database classification. 冰奶咖 with drink_form adds I plus milk-related notes words.'),
  alias_mode: z.enum(['expand', 'literal']).default('expand').describe('expand known whole terms per field and return applied_expansions; literal disables expansion. Ambiguity returns candidates without running the search.'),
  date_from: day.optional().describe('Inclusive date in existing database local calendar; timezone is not established.'),
  date_to: day.optional().describe('Inclusive date in existing database local calendar; timezone is not established.'),
  limit: z.number().int().min(1).max(50).default(10),
  offset: z.number().int().min(0).max(10000).default(0),
}).strict().refine(value => !value.notes_category || value.notes_query !== undefined,
  { message: 'notes_category requires notes_query', path: ['notes_category'] });
function parseSearch(input) {
  const result = searchSchema.parse(input);
  if (result.date_from && result.date_to && result.date_from > result.date_to) {
    throw new Error('date_from must not be after date_to');
  }
  return result;
}
const literalLike = value => `%${value.replace(/[=%_]/g, char => `=${char}`)}%`;
function sqlFilters(filters) {
  const plan = planSearch(filters);
  if (!plan.ready) throw new Error('Search requires clarification');
  filters = plan.filters;
  const bean = [], base = [], match = [];
  const beanParams = [], baseParams = [], matchParams = [];
  function textFilter(column, field, clauses, params) {
    const spec = plan.text[field];
    if (!spec) return;
    // Only private fixed column names enter SQL. Every term, including catalog
    // exclusions, is bound as a value and has LIKE wildcards escaped.
    const expression = spec.expanded ? `${column} COLLATE utf8mb4_unicode_ci` : column;
    clauses.push(`(${spec.terms.map(() => `${expression} LIKE ? ESCAPE '='`).join(' OR ')})`);
    params.push(...spec.terms.map(literalLike));
    if (spec.excluded_terms.length) {
      clauses.push(`NOT (${spec.excluded_terms.map(() => `${expression} LIKE ? ESCAPE '='`).join(' OR ')})`);
      params.push(...spec.excluded_terms.map(literalLike));
    }
  }
  if (filters.bean_id !== undefined) { bean.push('mb.id = ?'); beanParams.push(filters.bean_id); }
  textFilter('mb.beans_name', 'bean_name', bean, beanParams);
  textFilter('mb.process', 'process', bean, beanParams);
  textFilter('mb.roast_level', 'roast_level', bean, beanParams);
  if (filters.available_only) bean.push('mb.is_finished = 0');
  if (filters.dripper_id !== undefined) { base.push('d.id = ?'); baseParams.push(filters.dripper_id); }
  textFilter('d.name', 'dripper_name', base, baseParams);
  textFilter('d.material', 'dripper_material', base, baseParams);
  if (filters.drink_type) { base.push('b.H_I = ?'); baseParams.push(filters.drink_type); }
  if (filters.date_from) { base.push('b.brewed_at >= ?'); baseParams.push(`${filters.date_from} 00:00:00`); }
  if (filters.date_to) { base.push('b.brewed_at < DATE_ADD(?, INTERVAL 1 DAY)'); baseParams.push(filters.date_to); }
  if (filters.starred !== undefined) { match.push('b.starred = ?'); matchParams.push(filters.starred ? 1 : 0); }
  if (filters.min_aroma !== undefined) { match.push('b.aroma >= ?'); matchParams.push(filters.min_aroma); }
  textFilter('b.notes', 'notes_query', match, matchParams);
  return { bean, base, match, beanParams, baseParams, matchParams };
}
function beanMatches(bean, filters, plan = planSearch(filters)) {
  if (!bean) return filters.bean_id === undefined && filters.bean_name === undefined &&
    filters.process === undefined && filters.roast_level === undefined && !filters.available_only;
  return (filters.bean_id === undefined || bean.id === filters.bean_id)
    && matchesText(bean.beans_name, plan.text.bean_name)
    && matchesText(bean.process, plan.text.process) && matchesText(bean.roast_level, plan.text.roast_level)
    && (!filters.available_only || bean.is_finished === 0);
}
function baseMatches(brew, filters, dripper, plan = planSearch(filters)) {
  filters = plan.filters;
  const day = brew.brewed_at?.slice(0, 10);
  return (filters.dripper_id === undefined || dripper?.id === filters.dripper_id)
    && matchesText(dripper?.name, plan.text.dripper_name)
    && matchesText(dripper?.material, plan.text.dripper_material)
    && (!filters.drink_type || brew.H_I === filters.drink_type)
    && (!filters.date_from || (day && day >= filters.date_from))
    && (!filters.date_to || (day && day <= filters.date_to));
}
function refinementMatches(brew, filters, plan = planSearch(filters)) {
  return (filters.starred === undefined || Boolean(brew.starred) === filters.starred)
    && (filters.min_aroma === undefined || (brew.aroma != null && brew.aroma >= filters.min_aroma))
    && matchesText(brew.notes, plan.text.notes_query);
}
module.exports = { id, searchSchema, parseSearch, sqlFilters, beanMatches, baseMatches, refinementMatches };
