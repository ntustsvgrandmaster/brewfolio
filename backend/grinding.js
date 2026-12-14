// Profiles and snapshots are bounded, user-owned text documents. No foreign
// account IDs are accepted or dereferenced, including for deleted grinders.
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const text = (v,n) => typeof v === 'string' && v.length <= n && !v.includes('\0');
const fields = (v,limits) => object(v) && Object.keys(v).every(k =>
  Object.hasOwn(limits,k) && text(v[k],limits[k]));
function machine(m) {
  return fields(m,{id:64,name:80,model:100,unit:20,direction:10,burr:100,zero:100,note:300})
    && !!m.name?.trim() && !!m.id?.trim() && ['unknown','coarser','finer'].includes(m.direction);
}
function machines(list) {
  return Array.isArray(list) && list.length <= 30 && list.every(machine)
    && new Set(list.map(m=>m.id)).size === list.length && fits(list);
}
function fits(data) { return Buffer.byteLength(JSON.stringify(data)) <= 65535; }
function grinding(g) {
  if (!object(g)) return false;
  const { grinder, ...rest } = g;
  return fields(rest,{source:8,label:80,shop:100,degree:8,note:500})
    && ['self','shop','other'].includes(g.source)
    && (!g.shop || g.source === 'shop')
    && (!g.degree || ['極細','細','中細','中','中粗','粗','極粗'].includes(g.degree))
    && (grinder == null || (g.source === 'self' && machine(grinder)));
}
function details(d) {
  if (!object(d)) return false;
  const { profiles, ...rest } = d;
  return fields(rest,{roasted:10,opened:10,stock:12,flavor:500})
    && [d.roasted,d.opened].every(v=>!v || (/^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v)))
    && (!d.stock || /^\d+(\.\d+)?$/.test(d.stock))
    && Array.isArray(profiles) && profiles.length <= 20
    && profiles.every(p=>fields(p,{shop:100,setting:48,label:80,source:8}) && ['shop','self'].includes(p.source)
      && (p.source==='shop' || (!p.shop && !p.setting))) && fits(d);
}
module.exports={machines,grinding,details};
