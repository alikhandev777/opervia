'use strict';
/** Only sync the currently unlocked profile to its original authenticated authority. */
class AutoSync {
  #running = false; #controller = null; #last = { state: 'IDLE', at: null };
  constructor(manager, apiProvider) { this.manager = manager; this.apiProvider = apiProvider; }
  get status() { return { ...this.#last }; }
  cancel() { this.#controller?.abort(); }
  async tick() {
    if (this.#running || !this.manager.active || this.manager.busy) return;
    this.#running = true; this.#controller = new AbortController();
    try {
      await this.manager.run(async () => {
        const active = this.manager.active;
        if (!active || !active.profile.list().some(row => row.state === 'PENDING')) { this.#last = { state: 'IDLE', at: Date.now() }; return; }
        let api;
        try { api = this.apiProvider(); } catch { this.#last = { state: 'DISCONNECTED', at: Date.now() }; return; }
        if (api.origin !== active.origin) { this.#last = { state: 'AUTH_REQUIRED', at: Date.now() }; return; }
        this.#last = { state: 'SYNCING', at: Date.now() };
        const result = await active.profile.sync(api, this.#controller.signal);
        this.#last = { state: result.status, at: Date.now(), sent: result.sent };
      });
    } catch { this.#last = { state: 'RETRY_LATER', at: Date.now() }; }
    finally { this.#running = false; this.#controller = null; }
  }
}
module.exports = { AutoSync };
