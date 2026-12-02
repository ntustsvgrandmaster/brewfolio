// Ratios are estimates from recorded inputs, not measured drink output.
const ratioInterpretation = {
  source: 'recorded_input_parameters',
  water_to_coffee_ratio: 'poured water ml / coffee g; excludes ice',
  ice_fraction: 'ice g / (poured water ml + ice g), assuming water density approximately 1 g/ml; not measured beverage volume or extraction yield',
  missing: 'null if required inputs are missing, non-finite or invalid; ice=0 is valid, missing ice is not zero',
};
const numeric = value => value == null ? null : Number(value);
function derivedRatios(row) {
  const water = numeric(row.water_vol), coffee = numeric(row.bean_weight), ice = numeric(row.ice_vol);
  return {
    water_to_coffee_ratio: Number.isFinite(water) && water > 0 && Number.isFinite(coffee) && coffee > 0 ? water / coffee : null,
    ice_fraction: Number.isFinite(water) && water > 0 && Number.isFinite(ice) && ice >= 0 ? ice / (water + ice) : null,
  };
}
function metricValue(row, name) {
  if (name === 'water_temperature_c') {
    const value = numeric(row.water_temp);
    return Number.isFinite(value) && value >= 1 && value <= 100 ? value : null;
  }
  return derivedRatios(row)[name];
}
// Private fixed SQL expressions. 1e0 forces floating-point division rather than
// MySQL's four-decimal integer division, important at inclusive ratio bounds.
const metricSql = Object.freeze({
  water_temperature_c: 'CASE WHEN b.water_temp BETWEEN 1 AND 100 THEN b.water_temp ELSE NULL END',
  water_to_coffee_ratio: 'CASE WHEN b.water_vol > 0 AND b.bean_weight > 0 THEN 1e0 * b.water_vol / NULLIF(b.bean_weight, 0) ELSE NULL END',
  ice_fraction: 'CASE WHEN b.water_vol > 0 AND b.ice_vol >= 0 THEN 1e0 * b.ice_vol / NULLIF(b.water_vol + b.ice_vol, 0) ELSE NULL END',
});
function ratioMatches(row, filters) {
  const ratios = derivedRatios(row);
  return ['water_to_coffee_ratio', 'ice_fraction'].every(key => {
    const range = filters[key];
    return !range || (ratios[key] !== null &&
      (range.min === undefined || ratios[key] >= range.min) &&
      (range.max === undefined || ratios[key] <= range.max));
  });
}
function summaryMetric(values, total) {
  const valid = values.filter(value => value !== null && Number.isFinite(value)).sort((a,b) => a-b);
  const count = valid.length, middle = Math.floor(count / 2);
  return { valid_count: count, missing_or_invalid_count: total - count,
    min: count ? valid[0] : null, max: count ? valid[count-1] : null,
    median: count ? (count % 2 ? valid[middle] : valid[middle-1] / 2 + valid[middle] / 2) : null };
}
function summarize(rows) {
  return Object.fromEntries(Object.keys(metricSql).map(name => [name,
    summaryMetric(rows.map(row => metricValue(row, name)), rows.length)]));
}
module.exports = { derivedRatios, ratioInterpretation, ratioMatches, metricSql, summarize };
