(async () => {
  document.getElementById('login-screen').hidden = true;
  document.getElementById('app-shell').hidden = false;
  allBrews = [
    { id: 90046, display_number:1, beans_display: '哥斯大黎加 音樂家系列 莫札特 葡萄乾式蜜處理 淺焙 '.repeat(5), H_I:'H', brewed_at:'2026-12-07T09:00:00Z', starred:1, notes:'花香' },
    { id: 44, display_number:2, beans_display:'測試豆 淺焙', H_I:'I', brewed_at:'2026-12-06T09:00:00Z', notes:'花香' },
    { id: 45, display_number:3, beans_display:'另一款豆', H_I:'H', brewed_at:'2026-12-05T09:00:00Z' }
  ];
  populateFilterOptions(allBrews);
  applyFilters();
  const host = document.querySelector('.container');
  const shell = document.querySelector('.records-shell');
  const toolbar = document.querySelector('.list-toolbar');
  const panel = document.getElementById('record-filter-panel');
  const targets = ['#filter-notes','#filter-bean','#filter-roast','.temperature-segments','#filter-starred-btn'];
  const tick = () => new Promise(resolve => setTimeout(resolve, 50));
  const box = el => { const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}; };
  const visible = el => !!el.getClientRects().length;
  const snapshot = () => targets.map(s => {const el=document.querySelector(s);return visible(el)?box(el):null;});
  const results = [];
  const errors = [];
  for (const width of [1440,1200,1140,1139,1024,800,639,375,640]) {
    // Isolate exact CONTENT widths, including those above the production max-width.
    host.style.maxWidth='none'; host.style.width=(width+48)+'px';
    shell.style.boxSizing='content-box'; shell.style.width=width+'px';
    panel.classList.add('is-open');
    setTemperatureFilter(''); document.getElementById('filter-notes').value=''; applyFilters();
    await tick();
    const mode = getComputedStyle(document.querySelector('.mobile-filter-toggle')).display !== 'none' ? 'narrow'
      : getComputedStyle(panel).display === 'contents' ? 'wide' : 'medium';
    const expected = width>=1140?'wide':width>=640?'medium':'narrow';
    if(mode!==expected) errors.push({width,reason:'wrong mode',mode,expected});
    const contentWidth = shell.clientWidth-parseFloat(getComputedStyle(shell).paddingLeft)-parseFloat(getComputedStyle(shell).paddingRight);
    if(Math.abs(contentWidth-width)>1) errors.push({width,reason:'wrong content width',contentWidth});
    const overflow = [...document.querySelectorAll('.records-layout,.list-toolbar,#list-content,.toolbar-options')]
      .filter(visible).filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className || el.id);
    if(overflow.length) errors.push({width,reason:'horizontal overflow',overflow});
    if(mode==='narrow') {
      panel.classList.remove('is-open'); await tick();
      if(getComputedStyle(panel).display!=='none') errors.push({width,reason:'collapsed panel visible'});
      panel.classList.add('is-open'); await tick();
      if(getComputedStyle(panel).display!=='grid') errors.push({width,reason:'expanded panel hidden'});
    }
    const rects = snapshot();
    for(let a=0;a<rects.length;a++) for(let b=a+1;b<rects.length;b++) {
      const ra=rects[a],rb=rects[b];
      if(ra&&rb&&Math.min(ra.right,rb.right)-Math.max(ra.x,rb.x)>1&&Math.min(ra.bottom,rb.bottom)-Math.max(ra.y,rb.y)>1)
        errors.push({width,reason:'controls overlap',a:targets[a],b:targets[b]});
    }
    if(width>=640) {
      const heads=[...document.querySelectorAll('.brew-table thead th')].map(el=>box(el).x);
      for(const row of document.querySelectorAll('.brew-table tbody tr')) {
        const cells=[...row.children].map(el=>box(el).x);
        if(cells.some((x,i)=>Math.abs(x-heads[i])>0.5)) errors.push({width,reason:'columns misaligned'});
      }
    }
    for(const temperature of ['H','I','']) {
      setTemperatureFilter(temperature);
      document.getElementById('filter-notes').value=temperature?'':'no-match'; applyFilters();
      await tick();
      const changed=snapshot().some((r,i)=>r&&rects[i]&&['x','y','w','h'].some(k=>Math.abs(r[k]-rects[i][k])>0.5));
      if(changed) errors.push({width,reason:'filter geometry changed',temperature});
    }
    results.push({contentWidth:width,mode,searchWidth:rects[0].w,overflow:overflow.length});
  }
  shell.style.cssText=''; host.style.cssText='';
  document.getElementById('filter-notes').value='';setTemperatureFilter('');await tick();
  const production={outerWidth:host.getBoundingClientRect().width,contentWidth:shell.clientWidth-48};
  if(production.outerWidth!==1200||production.contentWidth!==1152) errors.push({reason:'production max-width mismatch',production});
  // Production frame widths are clamped by max-width; check these separately
  // from the exact query-content-width tests above.
  const frames=[];
  for(const width of [1440,1200,1140,1139,1024,800,639,375]) {
    host.style.width=width+'px'; await tick();
    const frameBox=box(host), shellStyle=getComputedStyle(shell);
    const contentWidth=shell.clientWidth-parseFloat(shellStyle.paddingLeft)-parseFloat(shellStyle.paddingRight);
    const mode=getComputedStyle(document.querySelector('.mobile-filter-toggle')).display!=='none'?'narrow':getComputedStyle(panel).display==='contents'?'wide':'medium';
    const expected=contentWidth>=1140?'wide':contentWidth>=640?'medium':'narrow';
    if(mode!==expected) errors.push({width,reason:'production frame mode mismatch',contentWidth,mode});
    if(frameBox.w>Math.min(width,1200)+1) errors.push({width,reason:'production frame exceeds max-width'});
    const overflow=[...document.querySelectorAll('.records-layout,.list-toolbar,#list-content,.toolbar-options')].filter(visible).some(el=>el.scrollWidth>el.clientWidth+1);
    if(overflow) errors.push({width,reason:'production frame horizontal overflow'});
    frames.push({frameWidth:frameBox.w,contentWidth,mode});
  }
  document.querySelector('.header-actions [onclick*="view-management"]').click();
  if (!visible(document.querySelector('.management-links'))) errors.push({reason:'management navigation'});
  setView('view-add');
  initForm();
  const hot = document.getElementById('f-hi-hot');
  const iced = document.getElementById('f-hi-iced');
  const ice = document.getElementById('f-ice-vol');
  if (!hot.checked || ice.value !== '0') errors.push({reason:'hot default'});
  for (const width of [1440,1200,1140,1139,1024,800,640,639,375]) {
    host.style.width=width+'px';
    await tick();
    const segments = document.querySelector('#view-add .temperature-segments');
    const before = box(segments);
    iced.click();
    if (!iced.checked || hot.checked || box(segments).w !== before.w ||
        Math.abs(box(hot.parentElement).w-box(iced.parentElement).w)>1 ||
        segments.scrollWidth>segments.clientWidth+1 || (width<640 && before.h<44)) {
      errors.push({width,reason:'brew temperature selection or dimensions'});
    }
    ice.value='60';
    hot.click();
    if (ice.value !== '0' || !hot.checked || iced.checked) errors.push({width,reason:'hot ice reset'});
  }
  setView('view-detail');
  for (const ice_vol of [0, 90]) {
    renderDetail({id:42, bean_weight:15,water_vol:200,water_temp:93,ice_vol,
      H_I:ice_vol?'I':'H',grind:'2.1.0',dripper_name:'V60'.repeat(24),
      grinding:{source:'self',grinder:{name:'手磨'.repeat(24)},note:'test'.repeat(60)}});
    const card = document.querySelector('#view-detail .detail-section.accent-border');
    card.querySelector('details').open = true;
    const [,recipe,gear] = card.querySelectorAll('.param-items');
    for (const width of [1440,1200,1140,1139,1024,800,640,639,375,320]) {
      host.style.width = width+'px';
      const cells = [...recipe.children].map(box);
      if (cells.length !== (ice_vol ? 6 : 5) || cells[0].y !== cells[2].y ||
          cells[3].y <= cells[0].y || cells.some((c,i)=>Math.abs(c.x-cells[i%3].x)>1) ||
          [...gear.children].slice(0,3).some((el,i)=>Math.abs(box(el).x-cells[i].x)>1)) {
        errors.push({width,ice_vol,reason:'recipe or equipment column alignment'});
      }
      if ([card,...card.querySelectorAll('.param-items,.param-value,.grind-summary')].some(el=>el.scrollWidth>el.clientWidth+1)) {
        errors.push({width,ice_vol,reason:'detail overflow'});
      }
    }
  }
  const pre=document.createElement('pre');pre.id='breakpoint-report';pre.textContent=JSON.stringify({results,production,frames,errors});document.body.append(pre);
})().catch(e => {const pre=document.createElement('pre');pre.id='breakpoint-report';pre.textContent=JSON.stringify({error:String(e),stack:e.stack});document.body.append(pre)});
