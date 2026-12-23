import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHomeLab } from '../home-lab/server.mjs';

// Change these values together, then use a new key for a new workspace.
// Repeating a key with different content is intentionally a conflict.
const lesson = {
  key: 'library-v1',
  name: 'Community library',
  objective: 'Make the public opening hours accurate.',
  squad: 'Visitor information',
  researcher: 'Hours researcher',
  idea: 'Check Saturday opening hours before the next newsletter'
};

// This client uses only local HTTP. The same calls work from your own UI.
export async function provision(url, plan = lesson) {
  const { token } = await (await fetch(url + '/api/session')).json();
  async function create(route, key, payload) {
    const response = await fetch(url + '/api/' + route, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        'Idempotency-Key': plan.key + '-' + key },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message ?? 'Request failed with HTTP ' + response.status);
    return data;
  }
  const { domain } = await create('domains', 'domain', { name: plan.name, objective: plan.objective });
  const path = 'domains/' + domain.id;
  const { squad } = await create(path + '/squads', 'squad', { name: plan.squad });
  const { agent } = await create('agents', 'researcher', {
    domainId: domain.id, squadId: squad.id, roleTemplateId: 'researcher',
    name: plan.researcher, purpose: plan.objective, provider: 'codex', runtime: 'docker-microvm',
    capabilities: ['context.read', 'artifact.write'], allowedOutputs: ['research-note']
  });
  const { idea } = await create(path + '/planning/idea', 'idea', {
    title: plan.idea, squadId: squad.id,
    description: 'Compare the two notices and ask the owner to confirm any differences.',
    evidence: 'Example only. The door sign says Saturday 10–14. The newsletter says 10–16.'
  });
  // A local worksheet exercises the public conversation API without a model.
  // Never send the seed message to a live Agent, even after activation.
  const conversation = await create(path + '/conversations/send', 'outline', {
    agentId: 'local', skillId: 'investigate',
    message: 'People keep arriving after we close on Saturdays.'
  });
  return { domain, squad, agent, idea, conversation };
}

export async function tutorial({ dataDir = '.workchoir/tutorial', port = 4320, address = '' } = {}) {
  const app = await createHomeLab({
    configPath: fileURLToPath(new URL('./domains.json', import.meta.url)), dataDir, port,
    temporal: { address, namespace: 'home-lab' }
  });
  try {
    const records = await provision(app.url);
    return { app, records };
  } catch (error) {
    await app.close();
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app, records } = await tutorial({
    port: Number(process.env.WORKCHOIR_TUTORIAL_PORT ?? 4320),
    address: process.env.WORKCHOIR_TUTORIAL_TEMPORAL_ADDRESS
  });
  console.log(records.domain.name + ' · ' + records.agent.name + ' (' + records.agent.state + ')');
  console.log('Open ' + app.url + '/#domain/' + records.domain.id);
  console.log('Open the local planning sheet ' + app.url + '/#ask/' + records.domain.id + '/' + records.conversation.id);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close().then(() => process.exit(0)); });
}
