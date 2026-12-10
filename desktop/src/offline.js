'use strict';
const $ = id => document.getElementById(id);
let state = { profiles: [], active: null }, busy = false;
const bridge = window.operviaOffline;
function render(next) {
  const selected = $('profile').value;
  const previousDevice = state.active?.scope.deviceId;
  state = next;
  if (!state.active || previousDevice !== state.active.scope.deviceId) $('draft-detail').textContent = '';
  $('profile').replaceChildren();
  for (const [i, entry] of state.profiles.entries()) {
    const option = document.createElement('option'); option.value = String(i);
    option.textContent = `${entry.origin} | user ${entry.scope.userId} | branch ${entry.scope.branchId}`;
    $('profile').append(option);
  }
  if ([...$('profile').options].some(o => o.value === selected)) $('profile').value = selected;
  $('locked').hidden = Boolean(state.active); $('active').hidden = !state.active;
  $('unlock').disabled = busy || !state.profiles.length;
  if (!state.active) { $('identity').textContent=''; $('lease').textContent=''; $('commands').replaceChildren(); $('catalog-results').replaceChildren(); $('catalog-search').value=''; $('catalog-info').textContent=''; $('warehouse').value=''; $('label').value=''; $('lines').value=''; return; }
  const { origin, scope, authorization, commands, catalog } = state.active;
  $('catalog-info').textContent = catalog ? `${catalog.count} products/variants cached, business date ${catalog.businessDate}${catalog.truncated?' (server limit reached)':''}. Stock and prices unavailable.` : 'No authorized unexpired catalog snapshot. Download online.';
  if (!catalog) $('catalog-results').replaceChildren();
  $('identity').textContent = `${origin} | User ${scope.userId} | Branch ${scope.branchId}`;
  $('lease').textContent = authorization.valid ? `Draft authorization valid until ${new Date(authorization.expiresAt).toLocaleString()}` : 'Authorization unavailable or expired. Existing drafts preserved; refresh online to create new ones.';
  $('save').disabled = busy || !authorization.valid;
  $('counts').textContent = `Automatic sync: ${state.sync?.state || 'IDLE'} | ` + ['PENDING','ACCEPTED','CONFLICT'].map(s => `${s}: ${commands.filter(c => c.state===s).length}`).join(' | ');
  $('commands').replaceChildren();
  for (const c of commands.slice(-100).reverse()) {
    const row=document.createElement('tr');
    for (const value of [c.commandId,new Date(c.occurredAt).toLocaleString(),c.state,c.attempts,c.result?.code || c.result?.receiptId || '—']) { const cell=document.createElement('td'); cell.textContent=String(value); row.append(cell); }
    const review = document.createElement('button'); review.type='button'; review.textContent='Review';
    review.addEventListener('click',()=>action(async()=>{ const r=await bridge.inspect(c.commandId); if(r.ok && state.active?.scope.deviceId===scope.deviceId) $('draft-detail').textContent=JSON.stringify(r.detail,null,2); return r; },'Original draft displayed. No changes made.'));
    const cell=document.createElement('td'); cell.append(review); row.append(cell); $('commands').append(row);
  }
}
async function action(fn, success) {
  if (busy) return; busy=true; document.querySelectorAll('button').forEach(b=>b.disabled=true);
  try { const r=await fn(); if(!r.ok) throw new Error(r.message); $('message').textContent=success; }
  catch(error) { $('message').textContent=error.message || 'Operation failed'; }
  finally { busy=false; document.querySelectorAll('button').forEach(b=>b.disabled=false); try { const r=await bridge.read(); if(r.ok) render(r.state); } catch { $('message').textContent='Could not read profile state'; } }
}
function takePassphrase(){const value=$('passphrase').value; $('passphrase').value=''; return value;}
$('enroll').addEventListener('click',()=>action(()=>bridge.enroll(takePassphrase()),'Profile enrolled and unlocked.'));
$('unlock').addEventListener('click',()=>{const entry=state.profiles[Number($('profile').value)]; if(entry) void action(()=>bridge.unlock(entry,takePassphrase()),'Profile unlocked.');});
$('lock').addEventListener('click',()=>action(()=>bridge.lock(),'Profile locked.'));
$('refresh').addEventListener('click',()=>action(()=>bridge.refresh(),'Authorization refreshed.'));
$('sync').addEventListener('click',()=>action(()=>bridge.sync(),'Synchronization pass finished. PENDING means work remains; check counts and reconnect or review conflicts.'));
$('draft').addEventListener('submit',event=>{event.preventDefault(); const lines=$('lines').value.trim().split(/\r?\n/).map(s=>s.split(',').map(v=>v.trim())); if(lines.some(l=>l.length!==2)){ $('message').textContent='Each line must contain a variant UUID and quantity.'; return; } void action(async()=>{ const r=await bridge.save({warehouseId:$('warehouse').value.trim(),label:$('label').value.trim(),cart:{lines:lines.map(([variantId,quantity])=>({variantId,quantity}))}}); if(r.ok){$('label').value='';$('lines').value='';} return r; },'Draft saved locally. No payment or sale recorded.');});
async function poll(){if(!busy){try{const r=await bridge.read();if(r.ok)render(r.state);}catch{}}}
void poll(); setInterval(poll,5000);

$('catalog-refresh').addEventListener('click',()=>action(()=>bridge.refreshCatalog(),'Catalog downloaded. Prices and stock are not included.'));
let searchEpoch=0;
$('catalog-search').addEventListener('input',async()=>{
  const epoch=++searchEpoch, identity=state.active?.scope.deviceId, q=$('catalog-search').value;
  $('catalog-results').replaceChildren();
  try {
    const r=await bridge.searchCatalog(q);
    if(epoch!==searchEpoch || !state.active || state.active.scope.deviceId!==identity || !state.active.catalog || !r.ok)return;
    for(const item of r.items){
      const b=document.createElement('button'); b.type='button'; b.textContent=`${item.productName} / ${item.variantName} (${item.sku})`;
      b.addEventListener('click',()=>{if(!state.active?.catalog || state.active.scope.deviceId!==identity)return; const previous=$('lines').value.trim(); $('lines').value=(previous?previous+'\n':'')+item.variantId+',1';}); $('catalog-results').append(b);
    }
  } catch {}
});
window.addEventListener('keydown',event=>{if(event.key==='F1' && state.active){event.preventDefault();$('catalog-search').focus();}});

$('backup').addEventListener('click',()=>action(()=>bridge.backup(),'Encrypted draft backup exported to selected folder. Store securely.'));
$('restore').addEventListener('click',()=>{
  if(!window.confirm('Restore only if the original profile is retired. Existing profiles will not be overwritten. The device identity is retained. Continue?'))return;
  void action(()=>bridge.restore(takePassphrase()),'Backup restored. Select it and unlock with the original passphrase.');
});
