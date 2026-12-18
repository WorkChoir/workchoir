export const demoProjects = [
  { id: 'platform-kit', name: 'Platform Kit', archetype: 'Platform', color: '#b3f68b', objective: 'Build tools that make small teams more capable.', description: 'A developer platform with a growing capability library.' },
  { id: 'waypoint', name: 'Waypoint', archetype: 'AI application', color: '#a5baff', objective: 'Help travelers make informed changes to their plans.', description: 'An AI-enabled travel application with guarded domain writes.' },
  { id: 'hearth', name: 'Hearth', archetype: 'Household', color: '#ffc99a', objective: 'Make everyday household coordination easier.', description: 'A family application with household-scoped assistance.' },
  { id: 'lesson-garden', name: 'Lesson Garden', archetype: 'Learning', color: '#c5b0ff', objective: 'Help teachers prepare thoughtful learning experiences.', description: 'A learning product with educator-reviewed content.' },
  { id: 'fieldnotes', name: 'Fieldnotes', archetype: 'Publishing', color: '#8dd8d2', objective: 'Turn useful ideas into a consistent publishing practice.', description: 'A personal publication with editorial and outreach workflows.' }
].map(p => ({ ...p, mode: 'demo', executor: 'demo', githubRepository: null, enabled: true, release: { enabled: false, baseBranch: 'main', mergeMethod: 'squash' } }));

export const productExamples = [
  { id: 'travel.propose-adjustment', archetype: 'AI application', name: 'Travel proposal', boundary: 'Prepare a typed proposal. The travel application owns acceptance and writes.', status: 'contract-example' },
  { id: 'household.propose-grocery-list', archetype: 'Household', name: 'Household assistance', boundary: 'Use only one household’s granted data. Purchasing is a separate authority.', status: 'contract-example' },
  { id: 'learning.prepare-lesson', archetype: 'Learning', name: 'Teacher content', boundary: 'Prepare a versioned lesson. Educators review it before publication.', status: 'contract-example' },
  { id: 'publishing.prepare-article', archetype: 'Publishing', name: 'Editorial package', boundary: 'Prepare source-linked content and channel drafts. No automatic publication.', status: 'contract-example' }
];
