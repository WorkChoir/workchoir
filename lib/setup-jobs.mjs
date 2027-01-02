import { AppError, digest } from './store.mjs';
import { workTypes } from './job-starters.mjs';
import { roleTemplates } from './agent-policy.mjs';

// A job template is inert text and fixture data. The only consumer is the
// editable setup form. Existing assignments, schedules and Skills are outside
// the template store, including on upgrade and rollback.
function check(ok, message, status = 400) {
  if (!ok) throw new AppError(status, 'job_template', message);
}
function exact(record, fields) {
  check(record && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field)),
  'Check the template fields. Runtime, commands, credentials, permissions and schedules cannot be imported.');
}
function text(value, limit) {
  check(typeof value === 'string' && value.trim() && value.length <= limit &&
    !/[\p{Cc}\p{Cf}]/u.test(value), 'Use bounded, single-line template labels.');
  return value.trim();
}
const fields = ['format', 'id', 'version', 'name', 'workType', 'role', 'capabilities', 'example',
  'objective', 'stages', 'expected', 'fixtures', 'migration'];
export function parseJobTemplate(input) {
  exact(input, fields);
  check(input.format === 'workchoir.job/v1', 'Unsupported template. This host reads workchoir.job/v1.');
  const id = text(input.id, 60);
  check(/^[a-z][a-z0-9-]{0,59}$/.test(id) && Number.isSafeInteger(input.version) && input.version > 0,
    'Use a lowercase template ID and a positive integer version.');
  const work = workTypes.find(t => t.id === input.workType);
  check(work && roleTemplates.some(t => t.id === input.role), 'Choose a supported work type and built-in role.');
  check(JSON.stringify(input.capabilities) === JSON.stringify(work.capabilities), 'Use only the suggested local capabilities.');
  check(Array.isArray(input.stages) && input.stages.length >= 1 && input.stages.length <= 6, 'Provide one to six stage criteria.');
  check(Array.isArray(input.fixtures) && input.fixtures.length === 3, 'Include match, mismatch and missing evidence fixtures.');
  const fixtures = input.fixtures.map(row => {
    exact(row, ['observed', 'status']);
    const observed = row.observed === null ? null : text(row.observed, 300);
    const status = observed === null ? 'unknown' : observed === text(input.expected, 300) ? 'match' : 'mismatch';
    check(row.status === status, 'A practice observation disagrees with its expected status.');
    return { observed, status };
  });
  check(new Set(fixtures.map(row => row.status)).size === 3, 'Practice needs all three evidence states.');
  return { format: input.format, id, version: input.version, name: text(input.name, 100),
    workType: work.id, role: input.role, capabilities: [...work.capabilities], example: text(input.example, 1000),
    objective: text(input.objective, 500), stages: input.stages.map(stage => text(stage, 180)),
    expected: text(input.expected, 300), fixtures, migration: text(input.migration, 500) };
}
export function builtInJob(work) {
  return parseJobTemplate({ format: 'workchoir.job/v1', id: 'starter-' + work.id, version: work.version,
    name: work.name, workType: work.id, role: work.role, capabilities: work.capabilities,
    example: work.example, objective: work.objective, stages: ['Agree on the request and its scope.', work.success],
    expected: work.success, fixtures: [{ observed: work.success, status: 'match' }, { observed: 'Different result', status: 'mismatch' },
      { observed: null, status: 'unknown' }], migration: 'Initial version. Keep existing team assignments.' });
}
export function jobLibrary(store) {
  const local = store.list('setupJobs').filter(row => row.active).map(row => ({
    job: store.get('setupJobVersions', row.active).template, revision: row.revision
  }));
  return { builtIn: workTypes.map(builtInJob), local };
}
export function reviewJob(store, input) {
  const rollback = input.action === 'rollback';
  check(rollback || input.action === 'import', 'Choose import or rollback.');
  const template = rollback ? null : parseJobTemplate(input.template);
  const id = rollback ? text(input.id, 60) : template.id;
  const heads = store.list('setupJobs');
  const head = heads.find(row => row.id === id);
  const current = head?.active ? store.get('setupJobVersions', head.active) : null;
  if (rollback) check(current && head.revision === input.revision, 'The template changed. Refresh first.', 409);
  else {
    check(head || heads.length < 50, 'This workspace holds up to 50 local template IDs.');
    check(template.version > (head?.highest ?? 0), 'Increase the version of this template or choose a new ID.', 409);
  }
  const next = rollback ? (current.previous ? store.get('setupJobVersions', current.previous).template : null) : template;
  const before = current?.template ?? null;
  const review = { id, revision: head?.revision ?? 0, before, next, action: input.action,
    changed: fields.filter(key => JSON.stringify(before?.[key]) !== JSON.stringify(next?.[key])) };
  return { ...review, previewDigest: digest(review) };
}
export function installJob(store, input, key) {
  check(typeof key === 'string' && key.length >= 8 && key.length <= 160, 'Provide an installation command key.');
  return store.command('setup-job:' + key, input, () => {
    const plan = reviewJob(store, input);
    check(plan.previewDigest === input.previewDigest, 'Template changed. Preview the changes again.', 409);
    const head = plan.revision ? store.get('setupJobs', plan.id) : null;
    const active = plan.action === 'import' ? store.create('setupJobVersions', {
      template: plan.next, previous: head?.active ?? null
    }).id : store.get('setupJobVersions', head.active).previous;
    const fields = { id: plan.id, active, highest: Math.max(head?.highest ?? 0, plan.next?.version ?? 0) };
    const saved = head ? store.put('setupJobs', fields, head.revision) : store.create('setupJobs', fields, plan.id);
    return { id: saved.id, revision: saved.revision, active: Boolean(active) };
  });
}
