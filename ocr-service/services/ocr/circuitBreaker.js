/** Per-provider circuit breaker to skip repeatedly failing remote/VLM backends during cooldown. */
export function createCircuitBreaker(options = {}) {
  const threshold = options.threshold ?? Number(process.env.OCR_CIRCUIT_BREAKER_THRESHOLD ?? 3);
  const cooldownMs = options.cooldownMs ?? Number(process.env.OCR_CIRCUIT_BREAKER_COOLDOWN_MS ?? 60000);
  const state = new Map();

  function getEntry(name) {
    let entry = state.get(name);
    if (!entry) {
      entry = { failures: 0, openUntil: 0 };
      state.set(name, entry);
    }
    return entry;
  }

  return {
    canAttempt(name, now = Date.now()) {
      const entry = getEntry(name);
      if (entry.openUntil <= now) return true;
      return false;
    },
    recordSuccess(name) {
      state.set(name, { failures: 0, openUntil: 0 });
    },
    recordFailure(name, now = Date.now()) {
      const entry = getEntry(name);
      entry.failures += 1;
      if (entry.failures >= threshold) {
        entry.openUntil = now + cooldownMs;
      }
      return entry;
    },
    status(name) {
      return { ...getEntry(name) };
    },
    reset() {
      state.clear();
    },
  };
}
