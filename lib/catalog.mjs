export const workflows = [
  { id: 'development', name: 'Development', role: 'Developer', icon: 'code', outcome: 'A reviewed patch, with optional local application or an authorized GitHub PR and merge workflow', stages: ['Intake', 'Prepare', 'Validate', 'Review'], runnable: true },
  { id: 'design', name: 'Design', role: 'Designer', icon: 'design', outcome: 'A reviewable design brief with options and acceptance criteria', stages: ['Brief', 'Explore', 'Evaluate', 'Review'], runnable: true },
  { id: 'marketing', name: 'Marketing', role: 'Marketer', icon: 'spark', outcome: 'A campaign draft with audience, claims and measurement plan', stages: ['Audience', 'Draft', 'Check claims', 'Review'], runnable: true },
  { id: 'observability', name: 'Observability', role: 'Investigator', icon: 'pulse', outcome: 'A source-linked investigation and proposed next actions', stages: ['Signal', 'Investigate', 'Assess', 'Review'], runnable: true },
  { id: 'connections', name: 'Connections', role: 'Relationship manager', icon: 'people', outcome: 'A relationship brief and outreach draft, ready for review', stages: ['Context', 'Prepare', 'Check', 'Review'], runnable: true }
];

export function demoIssues(project) {
  return [
    { number: 1, title: 'Handle whitespace in greeting names', body: 'The greeting function should trim surrounding whitespace. Add a regression test. Keep the existing behavior for empty names.', url: null, updatedAt: '2026-12-18T00:00:00Z', source: 'synthetic', projectId: project.id },
    { number: 2, title: 'Make the first-use experience easier to understand', body: 'Prepare a design brief for a clearer first-use experience. Include alternatives and a short usability evaluation plan.', url: null, updatedAt: '2026-12-18T00:00:00Z', source: 'synthetic', projectId: project.id }
  ];
}
