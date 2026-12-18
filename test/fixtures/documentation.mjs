import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const domainId = 'bulletin';
export const archived = 'archive';
export const publicText = 'The editorial desk sends approved notices to the public bulletin.';
export const question = 'Where do approved notices go?';
export const response = 'The desk sends approved notices to the public bulletin.';
export const gapTitle = 'Document the rollback procedure';
export const localModel = ({ kind }) => {
  if (kind === 'ask') return { answer: response, uncertain: false, refs: [1] };
  const actors = [{ id: 'desk', label: 'Editorial desk' }, { id: 'page', label: 'Public bulletin' }];
  const link = { from: 'desk', to: 'page', label: 'Send approved notice', refs: [1] };
  return {
    title: 'How notices reach the bulletin', overview: publicText, refs: [1],
    architecture: { nodes: actors.map(actor => ({ ...actor, description: actor.label + ' handles notices.', refs: [1] })), edges: [link] },
    sequence: { actors, messages: [link] },
    sections: [{ title: 'Publishing a notice', body: 'Only approved notices reach the bulletin.',
      steps: ['Review the notice.', 'Check the public bulletin.'], refs: [1] }],
    gaps: [{ title: gapTitle, detail: 'What happens if a notice must be withdrawn?', refs: [1] }],
  };
};

export async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'home-lab-documentation-'));
  const repo = join(root, 'repo'), library = join(root, 'library'), configPath = join(root, 'config.json');
  const dataDir = join(root, 'data');
  let server;
  t.after(async () => {
    try { await server?.close(); } finally { await rm(root, { force: true, recursive: true }); }
  });
  const put = async (path, text, base = repo) => {
    const location = join(base, path);
    await mkdir(dirname(location), { recursive: true });
    await writeFile(location, text);
  };
  await put('README.md', publicText);
  await put('overview.md', 'Archived handbooks record how public notices were reviewed.', library);
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '--all');
    git('commit', '--quiet', '-m', 'Fixture documentation');
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet');
  commit();
  const repository = { id: 'primary', kind: 'repository', repositoryPath: repo };
  const documentation = { repositories: [{ repositoryBindingId: repository.id }], model: 'codex', focus: 'Trace public notices.' };
  const domain = { id: domainId, name: 'Public bulletin', resources: [repository], documentation };
  const configure = domains => writeFile(configPath, JSON.stringify({ domains }));
  await configure([domain]);
  const start = async (createHomeLab, documentationModel = localModel) => {
    await server?.close();
    server = await createHomeLab({ dataDir, port: 0, configPath, documentationModel });
    return server;
  };
  return { root, repo, library, configPath, domain, configure, put, commit, start };
}
