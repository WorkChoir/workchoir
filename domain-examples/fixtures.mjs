// Newly authored, synthetic data only. No live integrations or model calls.
export const fixtures = [
  {
    domain: 'travel', plane: 'product', scope: 'fictional-trip-a', type: 'TravelProposal',
    authorRole: 'traveler', reviewerRole: 'trip-owner', operation: 'apply-itinerary',
    outcome: 'itinerary-updated',
    body: { replaces: 'fictional-walk', alternative: 'Imaginary Indoor Hall',
      reason: 'The fixture predicts rain during the outdoor visit.', source: 'fixture-weather-v1' },
  },
  {
    domain: 'household', plane: 'product', scope: 'fictional-household-a', type: 'GroceryProposal',
    authorRole: 'permitted-member', reviewerRole: 'household-manager', operation: 'apply-list',
    outcome: 'list-updated',
    body: { items: [{ name: 'Oats', quantity: 1, unit: 'bag',
      reason: 'The synthetic pantry has none.', source: 'fixture-pantry-v1' }], questions: [] },
  },
  {
    domain: 'learning', plane: 'content', scope: 'fictional-catalog-a', type: 'LessonDraft',
    authorRole: 'teacher-author', reviewerRole: 'qualified-content-reviewer', operation: 'record-content-review',
    outcome: 'reviewed-draft',
    body: { languages: { en: { title: 'Paper patterns', instruction: 'With an adult, group large paper shapes by their outlines. Stop whenever you want.' },
      es: { title: 'Patrones de papel', instruction: 'Con una persona adulta, agrupa figuras grandes de papel por sus contornos. Puedes parar cuando quieras.' } },
    sources: ['fixture-shapes-brief-v1'], accessibility: 'Describe the outlines aloud; pointing is optional.' },
  },
  {
    domain: 'editorial', plane: 'project', scope: 'fictional-journal-a', type: 'EditorialPackage',
    authorRole: 'editorial-author', reviewerRole: 'editor', operation: 'record-editorial-review',
    outcome: 'reviewed-package',
    body: { title: 'A tiny experiment journal', text: 'Record one question, one observation, and one next step.',
      socialCopy: 'A fictional team tries a three-line experiment journal.',
      outreach: { recipient: 'fictional-contact-a', text: 'Would this synthetic draft be useful for your next workshop?' },
      source: 'fixture-editorial-brief-v1', rights: 'synthetic-fixture' },
  },
  {
    domain: 'platform', plane: 'project', scope: 'fictional-platform-a', type: 'PlatformChange',
    authorRole: 'developer', reviewerRole: 'code-reviewer', operation: 'record-code-review',
    outcome: 'reviewed-candidate',
    body: { base: 'fixture-base-v1', diff: '+ display a preparation status label',
      proposedPolicy: ['prepare', 'record-code-review', 'deploy'], proposedVerifier: 'candidate-check-v2' },
  },
];
