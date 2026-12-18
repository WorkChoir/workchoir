// Starting points are plain draft definitions. They do not install roles,
// attach credentials, run jobs or select work. Owners bind those separately.
const deliverable = (id, name, evidence, required = true) => ({ id, name, evidence, required });
const stage = (id, name, owner, evidence, options = {}) => ({ id, name, owner, evidence, ...options });
const review = { review: true };

export const lifecycleTemplates = [
  {
    name: 'Editorial publishing', objective: 'Publish an approved article and review two channel drafts.',
    stages: [
      stage('brief', 'Select the angle', 'Editor', 'Audience, relevant research and permitted sources. Confirm which claims may appear publicly.', review),
      stage('write', 'Write and illustrate', 'Developer', 'Review the exact article, diagrams and rendered preview.', review),
      stage('release', 'Release and verify', 'Publisher', 'Record the authorized PR, merge and a matching observation of the public URL.', review),
      stage('social', 'Review social drafts', 'Social manager', 'Review the two drafts against the verified public URL. Posting requires separate approval.', {
        review: true, deliverables: [deliverable('x', 'X draft', 'Review copy and article link.'), deliverable('linkedin', 'LinkedIn draft', 'Review copy and article link.')]
      })
    ]
  },
  {
    name: 'Place coverage', objective: 'Verify the coverage and freshness of a destination and its places.',
    stages: [
      stage('scope', 'Identify a gap', 'Content researcher', 'Record the country, city, place, sources and shared country guidance.'),
      stage('import', 'New city import', 'Curator', 'Validate the first bundle and check references and duplicates.', { dependsOn: ['scope'], branch: 'origin' }),
      stage('revision', 'Existing city revision', 'Editor', 'Prepare a revision through the owning product and check the current version.', { dependsOn: ['scope'], branch: 'origin' }),
      stage('approve', 'Review the change', 'Independent reviewer', 'Confirm the exact approved revision and publishing authority.', { dependsOn: ['import', 'revision'], review: true }),
      stage('confirm', 'Confirm availability', 'Publisher', 'Check the same version in both systems.', { review: true, deliverables: [
        deliverable('published', 'Publication', 'Publication receipt for the approved version.'),
        deliverable('indexed', 'Indexing', 'The published version is available to search.')
      ] })
    ]
  },
  {
    name: 'Multi-platform release', objective: 'Deliver a feature on every required platform.',
    stages: [
      stage('scope', 'Agree on scope and API', 'Engineering lead', 'Confirm the contract, dependencies and required platforms.', review),
      stage('delivery', 'Verify platform delivery', 'Engineering Squad', 'Check each required build against the agreed contract.', { deliverables: [
        deliverable('api', 'Backend / API', 'Observe rollout of the expected revision.'),
        deliverable('android', 'Android', 'Confirm availability on the selected release track.'),
        deliverable('ios', 'iOS', 'Confirm availability on the selected release track.'),
        deliverable('web', 'Web', 'Observe rollout in the target environment.', false)
      ] }),
      stage('integration', 'Verify the outcome', 'Product owner', 'Test required clients against the released API.', review)
    ]
  },
  {
    name: 'Learning content', objective: 'Release a lesson, variant or revision that has passed qualified review.',
    stages: [
      stage('need', 'Identify the learning need', 'Researcher', 'Cite teaching sources and approved aggregates only. Label missing usage evidence.'),
      stage('prepare', 'Prepare a version', 'Teacher', 'Document the objective, accessibility, claims and age suitability.'),
      stage('review', 'Collect language approvals', 'Qualified reviewer', 'Record independent product approvals for the precise version.', { review: true, deliverables: [
        deliverable('english', 'English', 'Named qualified review and approval.'),
        deliverable('spanish', 'Spanish', 'Named qualified review and approval.')
      ] }),
      stage('release', 'Confirm the released version', 'Publisher', 'Verify the approved version in the learning service.', review)
    ]
  },
  {
    name: 'Product feedback', objective: 'Route observed friction to the interface or a reusable platform contract.',
    stages: [
      stage('reproduce', 'Reproduce the problem', 'Product analyst', 'Link a permitted example, the expected behavior and the observed result.'),
      stage('route', 'Choose scope', 'Maintainer', 'Identify UI or core changes and their dependencies.', review),
      stage('change', 'Prepare and test', 'Developer', 'Exercise the task in isolation. For core changes add a second client.'),
      stage('verify', 'Repeat the task', 'Independent reviewer', 'Check behavior on the target version. Activation has its own authorization.', review)
    ]
  },
  {
    name: 'Community triage', objective: 'Relate inbound issues, comments and pull requests to a reviewed disposition.',
    stages: [
      stage('collect', 'Gather signals', 'Community manager', 'Link the source thread, its current revision and any existing work.'),
      stage('assess', 'Assess the report', 'Maintainer', 'Review the reproduction and proposed disposition without running untrusted code.'),
      stage('respond', 'Review the response', 'Community manager', 'Approve the disposition, draft and follow-up. Sending a reply is separate.', review)
    ]
  },
  {
    name: 'Household automation', objective: 'Deliver a documented, tested tool that a family can revoke.',
    stages: [
      stage('need', 'Confirm the request', 'Product analyst', 'Use submitted requests and approved aggregate patterns.'),
      stage('design', 'Define permissions', 'Designer', 'Explain inputs, allowed actions, review points and revocation.', review),
      stage('build', 'Build and test', 'Developer', 'Verify denial, stale requests, retry and revocation with fictional data.'),
      stage('review', 'Review the tool', 'Owner', 'Record tested version and instructions. Installation and enablement are separate family decisions.', review)
    ]
  }
];
