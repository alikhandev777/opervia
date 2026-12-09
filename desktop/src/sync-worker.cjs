'use strict';
const { canonical, normalizeScope } = require('./queue-store.cjs');
function retryDelay(attempts) { return Math.min(300000, 1000 * 2 ** Math.min(attempts, 9)); }
/** Runs a single bounded pass. The sender must authenticate to the correct authority and
 * implement durable, transactional server idempotency. Not wired to any existing API. */
class SyncWorker {
  #running = false;
  constructor(store, sender, { clock = Date.now, maxPerPass = 50 } = {}) {
    if (!Number.isSafeInteger(maxPerPass) || maxPerPass < 1 || maxPerPass > 1000) throw new Error('Invalid batch limit');
    this.store = store; this.sender = sender; this.clock = clock; this.maxPerPass = maxPerPass;
  }
  async runOnce(signal) {
    if (this.#running) return { status: 'BUSY', sent: 0 };
    this.#running = true;
    let sent = 0;
    try {
      for (const entry of this.store.list()) {
        if (signal?.aborted || sent >= this.maxPerPass) break;
        const current = this.store.get(entry.command.commandId);
        if (!current || current.state !== 'PENDING' || current.nextAttemptAt > this.clock()) continue;
        if (current.command.dependsOn.some((id) => this.store.get(id)?.state !== 'ACCEPTED')) continue;
        let response;
        sent++;
        try { response = await this.sender(current.command, { signal }); }
        catch {
          if (!signal?.aborted) this.store.retry(current.command.commandId, this.clock() + retryDelay(current.attempts));
          continue;
        }
        if (signal?.aborted) break; // The same command remains pending; retry must be idempotent at authority.
        if (response?.commandId !== current.command.commandId || !response.scope || canonical(normalizeScope(response.scope)) !== canonical(this.store.scope)) throw new Error('Untrusted or mismatched synchronization response');
        if (response.status === 'AUTH_REQUIRED') return { status: 'AUTH_REQUIRED', sent };
        if (response.status === 'RETRY') {
          this.store.retry(current.command.commandId, this.clock() + retryDelay(current.attempts));
          continue;
        }
        if (response.status === 'ACCEPTED' || response.status === 'CONFLICT') {
          if (response.status === 'ACCEPTED' && (typeof response.receiptId !== 'string' || !response.receiptId)) throw new Error('Missing durable receipt ID');
          if (response.status === 'CONFLICT' && (typeof response.code !== 'string' || !response.code)) throw new Error('Missing conflict code');
          this.store.settle(current.command.commandId, response.status, response);
          continue;
        }
        throw new Error('Unknown synchronization response');
      }
      const pending = this.store.list().some(row => row.state === 'PENDING');
      return { status: signal?.aborted ? 'CANCELLED' : pending ? 'PENDING' : 'COMPLETE', sent };
    } finally { this.#running = false; }
  }
}
module.exports = { SyncWorker, retryDelay };
