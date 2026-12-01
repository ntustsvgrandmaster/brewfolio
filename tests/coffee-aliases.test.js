const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../backend/coffee/aliases.json');
const { normalizeAlias, resolveAlias, splitAliasLabels, resolveAliasLabels } = require('../backend/coffee/alias-catalog');
const byId = new Map(catalog.entries.map(entry => [entry.id, entry]));

test('alias catalog has unique IDs and no normalized collisions within a category', () => {
  const ids = new Set(), terms = new Set(), refs = new Set(catalog.references.map(ref => ref.id));
  for (const entry of catalog.entries) {
    assert.match(entry.id, /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/u);
    assert.ok(!ids.has(entry.id), entry.id); ids.add(entry.id);
    assert.ok(entry.canonical && Array.isArray(entry.aliases) && entry.aliases.length);
    for (const name of [entry.canonical, ...entry.aliases]) {
      assert.equal(name, name.trim());
      const key = `${entry.category}:${normalizeAlias(name)}`;
      assert.ok(!terms.has(key), `Duplicate alias: ${key}`); terms.add(key);
    }
    for (const id of entry.reference_ids || []) assert.ok(refs.has(id), `Unknown reference: ${id}`);
  }
});

test('compound aliases reference distinct valid concepts and cannot hide ambiguities or literal aliases', () => {
  const terms = new Set();
  for (const compound of catalog.compound_aliases) {
    const term = normalizeAlias(compound.term);
    assert.ok(!terms.has(term), compound.term); terms.add(term);
    assert.equal(compound.combination, 'all');
    assert.ok(compound.expands_to.length >= 2);
    assert.equal(new Set(compound.expands_to).size, compound.expands_to.length);
    for (const id of compound.expands_to) assert.ok(byId.has(id), id);
    assert.ok(!catalog.ambiguous_terms.some(item => normalizeAlias(item.term) === term));
    assert.ok(!catalog.entries.some(entry => [entry.canonical, ...entry.aliases]
      .some(alias => normalizeAlias(alias) === term)));
  }
});

test('catalog test cases run automatically, including compound expansions and ambiguity candidates', () => {
  for (const example of catalog.tests) {
    const result = resolveAlias(example.input);
    assert.equal(result.status, example.status, example.input);
    assert.deepEqual(result.matches.map(match => match.id), example.matched_ids, example.input);
    if (example.candidate_ids) assert.deepEqual(result.candidates.map(match => match.id), example.candidate_ids, example.input);
    if (example.combination) assert.equal(result.combination, example.combination, example.input);
  }
});

test('iced milk coffee explicitly preserves both dimensions and reports its vocabulary expansion', () => {
  const result = resolveAlias('  冰奶咖  ');
  assert.equal(result.status, 'matched');
  assert.equal(result.combination, 'all');
  assert.deepEqual(result.matches.map(match => match.id), ['drink.iced', 'drink_form.milk']);
  assert.deepEqual(result.matches.map(match => match.category), ['drink_type', 'drink_form']);
  assert.equal(result.matches[0].value, 'I');
  assert.equal(result.matches[1].field, null);
  assert.equal(result.matches[1].value, undefined);
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.applied_expansions, [{input:'  冰奶咖  ', expands_to:['drink.iced','drink_form.milk']}]);
});

test('a single category never silently applies or drops part of a compound alias', () => {
  for (const category of ['drink_type','drink_form','processing']) {
    const result = resolveAlias('冰奶咖', {category});
    assert.equal(result.status, 'requires_multiple_categories');
    assert.deepEqual(result.matches, []);
    assert.deepEqual(result.candidates, []);
    assert.equal(result.combination, 'all');
    assert.deepEqual(result.required_expansions.map(entry => entry.id), ['drink.iced','drink_form.milk']);
    assert.equal(result.applied_expansions, undefined);
  }
});

test('sensory fields bind only the five existing rating columns; descriptors have null fields', () => {
  const expected = { 'sensory.acidity': 'sour', 'sensory.sweetness': 'sweet',
    'sensory.bitterness': 'bitter', 'sensory.richness': 'richness', 'sensory.aroma': 'aroma' };
  for (const entry of catalog.entries.filter(entry => entry.category === 'sensory')) {
    assert.ok(Object.hasOwn(entry, 'field'), entry.id);
    assert.equal(entry.field, expected[entry.id] ?? null, entry.id);
  }
  for (const [input, field] of [['酸味','sour'],['酸質','sour'],['甜味','sweet'],['苦味','bitter'],['濃郁度','richness'],['香氣','aroma']]) {
    assert.equal(resolveAlias(input, { category: 'sensory' }).matches[0].field, field);
  }
  for (const input of ['Body','焦苦味','酒香','酒心巧克力']) {
    assert.equal(resolveAlias(input, { category: 'sensory' }).matches[0].field, null);
  }
});

test('related concepts are valid, reciprocal and never expanded as equivalent matches', () => {
  for (const entry of catalog.entries) {
    assert.ok(Array.isArray(entry.related_ids), entry.id);
    assert.equal(new Set(entry.related_ids).size, entry.related_ids.length);
    for (const id of entry.related_ids) {
      assert.notEqual(id, entry.id);
      assert.ok(byId.has(id), id);
      assert.ok(byId.get(id).related_ids.includes(entry.id), `${entry.id} -> ${id}`);
    }
  }
  for (const [input, id, related] of [
    ['半水洗','process.semi_washed','process.wet_hulled'],
    ['去皮日曬','process.pulped_natural','process.honey'],
    ['酒香','sensory.winey','sensory.fermented'],
    ['蛋糕濾杯','dripper.cake_style','dripper.kalita_wave'],
  ]) {
    const result = resolveAlias(input);
    assert.deepEqual(result.matches.map(match => match.id), [id]);
    assert.ok(result.matches[0].related_ids.includes(related));
  }
  // A compound descriptor relates to its parts; this does not make its parts
  // related to one another or make relationships transitive.
  assert.ok(byId.get('sensory.liqueur_chocolate').related_ids.includes('sensory.winey'));
  assert.ok(!byId.get('sensory.winey').related_ids.includes('sensory.chocolate'));
  assert.ok(!byId.get('equipment_brand.kalita').related_ids.includes('dripper.cake_style'));
});

test('negative rules explicitly distinguish catalog concepts from negative-only terms', () => {
  for (const rule of catalog.do_not_merge) {
    assert.equal(rule.enforcement, 'catalog_review_only');
    for (const id of rule.entry_ids) assert.ok(byId.has(id), id);
    for (const term of rule.terms) {
      const ids = catalog.entries.filter(entry => [entry.canonical, ...entry.aliases]
        .some(alias => normalizeAlias(alias) === normalizeAlias(term))).map(entry => entry.id);
      if (ids.length) {
        for (const id of ids) assert.ok(rule.entry_ids.includes(id), `${term}: ${id}`);
        assert.ok(!rule.negative_only_terms.includes(term), term);
      } else assert.ok(rule.negative_only_terms.includes(term), term);
    }
  }
});

test('compound names and reviewed domain examples resolve without shorter concept matches', () => {
  for (const [input, id] of [
    ['Mugen x Switch','dripper.mugen_switch'], ['厭氧日曬','process.anaerobic_natural'],
    ['冰咖啡','drink.iced'], ['Honey notes','sensory.honey'], ['藝妓','variety.geisha'],
    ['衣索比雅','country.ethiopia'], ['董山','region.doi_tung'], ['利姆','region.limu'],
    ['法式','roast.french'], ['City','roast.city'], ['Full City','roast.full_city'],
    ['中淺焙','roast.light_medium'], ['淺中焙','roast.medium_light'],
    ['特殊處理','process.special'], ['綜合','bean_type.blend'],
    ['單品','bean_type.single_origin'], ['焦苦味','sensory.roasty_bitter'],
    ['奶咖','drink_form.milk'], ['黑咖啡','drink_form.black'],
    ['日式冰手沖','method.flash_chill'], ['Flash Brew','method.flash_chill'],
    ['冰滴','method.cold_drip'], ['冷泡咖啡','method.cold_brew'],
    ['白蜜','process.white_honey'], ['蒙多諾沃','variety.mundo_novo'],
    ['Heirloom','variety.heirloom_label'], ['愛樂壓','brewer.aeropress'],
    ['聰明濾杯','dripper.clever'], ['卡莉塔','equipment_brand.kalita'],
  ]) {
    const result = resolveAlias(input);
    assert.equal(result.status, 'matched', input);
    assert.deepEqual(result.matches.map(match => match.id), [id], input);
  }
});

test('ambiguous terms do not select fields, roast scales or meanings without context', () => {
  for (const input of ['厚度','Honey','Mocha','摩卡','Light-Medium Roast']) {
    const result = resolveAlias(input);
    assert.equal(result.status, 'ambiguous', input);
    assert.deepEqual(result.matches, [], input);
  }
  assert.deepEqual(resolveAlias('厚度').candidates.map(entry => entry.id), ['sensory.body','sensory.richness']);
  assert.equal(resolveAlias('Honey', {category:'processing'}).matches[0].id, 'process.honey');
  assert.equal(resolveAlias('Honey', {category:'sensory'}).matches[0].id, 'sensory.honey');
  assert.equal(resolveAlias('義式', {category:'roast_level'}).matches[0].id, 'roast.italian');
  assert.equal(resolveAlias('義式', {category:'brew_method'}).status, 'unknown');
  assert.equal(resolveAlias('Mocha', {category:'brew_method'}).status, 'ambiguous');
  assert.equal(resolveAlias('Honey notes', {category:'processing'}).status, 'unknown');
});

test('normalization handles Latin accents/fullwidth without changing Japanese voicing or punctuation', () => {
  assert.equal(resolveAlias('  ＭＵＧＥＮ　ｘ　ＳＷＩＴＣＨ  ').matches[0].id, 'dripper.mugen_switch');
  assert.equal(resolveAlias('Catuaí').matches[0].id, 'variety.catuai');
  assert.equal(resolveAlias('Tarrazú').matches[0].id, 'region.tarrazu');
  assert.equal(normalizeAlias('ゲイシャ'), 'ゲイシャ');
  assert.equal(resolveAlias('ゲイシャ').matches[0].id, 'variety.geisha');
  assert.equal(normalizeAlias('Mugen × Switch'), 'mugen × switch');
  assert.notEqual(normalizeAlias('臺灣'), normalizeAlias('台灣'));
  assert.equal(resolveAlias('臺灣').matches[0].id, 'country.taiwan');
});

test('unknown qualifiers and literals remain intact; no substring or semantic inference', () => {
  for (const input of ['Supernatural','不喜歡花香','泰國董山','衣索比雅利姆','V60 02',
    '不喜歡冰奶咖','冰奶咖不要冰','熱奶咖','Semi Dry','Semi-Dry','湿刨','AA','花蝴蝶','翡翠莊園','咖樂迪','緩緩',"%' OR 1=1 --"]) {
    const result = resolveAlias(input);
    assert.equal(result.status, 'unknown', input);
    assert.equal(result.input, input);
    assert.deepEqual(result.matches, []);
  }
});

test('explicit compound-label parsing preserves mixed categories and rejects empty components', () => {
  const result = resolveAliasLabels('綜合・特殊處理');
  assert.deepEqual(result.parts.map(part => part.matches[0].id), ['bean_type.blend','process.special']);
  const scoped = resolveAliasLabels('綜合・特殊處理', {category:'processing'});
  assert.equal(scoped.parts[0].input, '綜合');
  assert.equal(scoped.parts[0].status, 'unknown');
  assert.equal(scoped.parts[1].matches[0].id, 'process.special');
  for (const separator of catalog.compound_labels.separators) {
    assert.deepEqual(splitAliasLabels(`水洗 ${separator} 特殊處理`), ['水洗','特殊處理']);
  }
  for (const input of ['AA/AB','Mugen x Switch','Mugen × Switch','水洗+日曬','綜合,特殊處理']) {
    assert.deepEqual(splitAliasLabels(input), [input]);
  }
  for (const input of ['', '水洗・・特殊處理','水洗・']) assert.throws(() => splitAliasLabels(input), RangeError);
});

test('alias helper rejects malformed or unbounded input and category typos', () => {
  for (const input of [null, 123, {}, ['Gesha']]) assert.throws(() => resolveAlias(input), TypeError);
  assert.throws(() => resolveAlias('a'.repeat(1025)), RangeError);
  assert.throws(() => resolveAlias('Honey', {category:'processsing'}), RangeError);
});
