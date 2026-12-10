'use strict';
const origin = document.getElementById('origin');
const status = document.getElementById('status');
const button = document.getElementById('connect');
window.operviaSetup.read().then((result) => { origin.value = result.origin; status.textContent = result.status; }).catch(() => { status.textContent = 'Could not read configuration.'; });
document.getElementById('connection').addEventListener('submit', async (event) => {
  event.preventDefault(); button.disabled = true; status.textContent = 'Checking server…';
  try { const result = await window.operviaSetup.connect(origin.value); status.textContent = result.ok ? 'Connected.' : result.message; }
  catch { status.textContent = 'Connection failed.'; }
  finally { button.disabled = false; }
});

document.getElementById('offline').addEventListener('click', () => { window.operviaSetup.openOffline().catch(() => { status.textContent = 'Could not open offline draft center.'; }); });
