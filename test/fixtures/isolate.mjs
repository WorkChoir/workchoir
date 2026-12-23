// Test servers must never register on an operator's task queue or open their
// portfolio, even when npm is invoked in a shell configured for a live worker.
for (const key of Object.keys(process.env)) {
  if (key === 'WORKCHOIR_CONNECTIONS' || (key.startsWith('HOMELAB_') && key !== 'HOMELAB_TEST_TEMPORAL')) delete process.env[key];
}
