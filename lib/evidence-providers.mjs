// Pin subjects in the trusted host catalog. A user message never becomes an
// endpoint, arbitrary GraphQL selection, filter, bearer credential or command.
const valid = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(value);
const requireValue = ok => { if (!ok) throw Error('Unsupported or ambiguous observation.'); };
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const has = (v, pattern) => typeof v === 'string' && pattern.test(v);
const positive = value => Number.isSafeInteger(value) && value > 0;
const json = body => ({ method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });
const only = list => { requireValue(list.length === 1); return list[0]; };
const definitions = {
  a2a: {
    title:'A2A task status', role:'developer', fields:['endpoint','taskId','contextId'],
    valid:c => valid(c.contextId) && valid(c.taskId) && has(c.endpoint,/^https:\/\/(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/) && !c.endpoint.endsWith('.localhost') && URL.canParse(c.endpoint),
    target:c => c.endpoint + ' · ' + c.taskId,
    async read(c,get) {
      const row = await get(c.endpoint + '/tasks/' + c.taskId, { headers:{'A2A-Version':'1.0'} });
      requireValue(row.id === c.taskId && row.contextId === c.contextId && has(row.status?.state,/^TASK_STATE_(SUBMITTED|WORKING|COMPLETED|FAILED|CANCELED|INPUT_REQUIRED|REJECTED|AUTH_REQUIRED)$/) &&
        (row.artifacts === undefined || Array.isArray(row.artifacts)));
      return { task:row.id, state:row.status.state, artifactCount:row.artifacts?.length ?? 0 };
    }
  },
  linear: {
    title:'Linear issue', role:'developer', fields:['issue','teamId'],
    valid: c => has(c.issue,/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,14}$/) && uuid(c.teamId),
    target: c => c.issue,
    async read(c, get) {
      const result = await get('https://api.linear.app/graphql', json({
        query:'query WorkChoirIssue($id:String!){issue(id:$id){identifier title state{name} team{id} updatedAt}}',
        variables:{id:c.issue}
      }));
      const issue = result.data?.issue;
      requireValue(!result.errors?.length && issue?.identifier === c.issue && issue.team?.id === c.teamId);
      return { issue:c.issue, title:issue.title, status:issue.state.name, updated:issue.updatedAt };
    }
  },
  slack: {
    title:'Slack mention', role:'researcher', fields:['channel','thread','sender','bot','workspace'],
    valid: c => has(c.channel,/^[CG][A-Z0-9]{6,23}$/) && has(c.thread,/^\d{10,12}\.\d{6}$/) &&
      [c.sender,c.bot].every(v => has(v,/^[UW][A-Z0-9]{6,23}$/)) && c.sender !== c.bot && has(c.workspace,/^T[A-Z0-9]{6,23}$/),
    target: c => c.channel + ' · ' + c.thread,
    async read(c, get) {
      const result = await get('https://slack.com/api/conversations.replies?' + new URLSearchParams({channel:c.channel,ts:c.thread,limit:1}));
      const root = result.messages?.[0];
      requireValue(result.ok === true && root?.ts === c.thread && (!root.thread_ts || root.thread_ts === c.thread) &&
        root.team === c.workspace && root.user === c.sender && !root.bot_id && !root.subtype && root.text?.includes('<@' + c.bot + '>'));
      return { channel:c.channel, thread:c.thread, mention:root.text, replies:root.reply_count ?? 0 };
    }
  },
  figma: {
    title:'Figma design node', role:'designer', fields:['fileKey','nodeId'],
    valid:c => valid(c.fileKey) && has(c.nodeId,/^\d{1,20}:\d{1,20}$/),
    target:c => c.fileKey + ' · ' + c.nodeId,
    async read(c, get) {
      const file = await get('https://api.figma.com/v1/files/' + c.fileKey + '/nodes?' + new URLSearchParams({ids:c.nodeId,depth:1}));
      const d = file.nodes?.[c.nodeId]?.document;
      requireValue(d?.id === c.nodeId);
      return { node:d.id, name:d.name, type:d.type, version:file.version,
        width:d.absoluteBoundingBox?.width ?? 'Unknown', height:d.absoluteBoundingBox?.height ?? 'Unknown' };
    }
  },
  sentry: {
    title:'Sentry issue status', role:'developer', fields:['organization','project','issue'],
    valid:c => valid(c.organization) && valid(c.project) && has(c.issue,/^\d{1,24}$/),
    target:c => [c.organization,c.project,c.issue].join('/'),
    async read(c, get) {
      const i = await get('https://sentry.io/api/0/organizations/' + c.organization + '/issues/' + c.issue + '/');
      requireValue(i.id === c.issue && i.project?.slug === c.project);
      return { issue:i.shortId, status:i.status, lastSeen:i.lastSeen, count:i.count, release:i.lastRelease?.version || 'Unknown' };
    }
  },
  testflight: {
    title:'TestFlight group build', role:'developer', fields:['groupId','buildId'],
    valid:c => uuid(c.groupId) && uuid(c.buildId),
    target:c => c.groupId + ' · ' + c.buildId,
    async read(c, get) {
      const result = await get('https://api.appstoreconnect.apple.com/v1/betaGroups/' + c.groupId + '/builds?limit=100');
      const build = only(result.data.filter(b => b.type === 'builds' && b.id === c.buildId));
      const a = build.attributes;
      return { group:c.groupId, build:c.buildId, version:a.version, expired:a.expired, processing:a.processingState,
        evidence:'Group membership only. Confirm tester availability separately.' };
    }
  },
  'google-play': {
    title:'Google Play release', role:'developer', fields:['packageName','track','versionCode'],
    valid:c => valid(c.packageName) && c.packageName.includes('.') && valid(c.track) && positive(c.versionCode),
    target:c => c.packageName + ' · ' + c.track + ' · ' + c.versionCode,
    async read(c, get) {
      const result = await get('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + c.packageName + '/tracks/' + c.track + '/releases');
      const row = only(result.releases.filter(r => r.track === c.track && r.activeArtifacts?.some(a => a.versionCode === c.versionCode)));
      return { version:c.versionCode, track:c.track, state:row.releaseLifecycleState, evidence:'Check rollout and availability for the intended audience separately.' };
    }
  },
  notion: {
    title:'Notion page status', role:'researcher', fields:['pageId'],
    valid:c => uuid(c.pageId),
    target:c => c.pageId,
    async read(c, get) {
      const page = await get('https://api.notion.com/v1/pages/' + c.pageId,{headers:{'Notion-Version':'2025-09-03'}});
      requireValue(page.object === 'page' && page.id === c.pageId && page.in_trash === false && !page.archived);
      return { page:page.id, lastEdited:page.last_edited_time };
    }
  },
  'ga4': {
    title:'Google Analytics aggregate', role:'researcher', fields:['property','days'],
    valid:c => has(c.property,/^\d{1,20}$/) && positive(c.days) && c.days <= 90,
    target:c => c.property + ' · ' + c.days + ' completed days',
    async read(c,get) {
      const result = await get('https://analyticsdata.googleapis.com/v1beta/properties/' + c.property + ':runReport',json({
        dateRanges:[{startDate:c.days + 'daysAgo',endDate:'yesterday'}], metrics:[{name:'activeUsers'}]
      }));
      requireValue(only(result.metricHeaders).name === 'activeUsers' && !result.dimensionHeaders?.length && !result.metadata?.subjectToThresholding);
      const n = only(only(result.rows).metricValues).value;
      requireValue(has(n,/^\d{1,16}$/));
      return { days:c.days, activeUsers:Number(n) < 10 ? 'Withheld' : n };
    }
  }
};

export function connector(config, common, validate) {
  if (!Object.hasOwn(definitions, common.kind)) return null;
  const d = definitions[common.kind];
  validate(d.valid(config));
  const scope = Object.fromEntries(d.fields.map(k => [k,config[k]]));
  return { ...common, id:config.id + ':read', roles:[d.role], title:d.title, target:d.target(scope), scope };
}

export async function providerEvidence(tool, get) {
  const values = await definitions[tool.kind].read(tool.scope,get);
  return Object.fromEntries(Object.entries(values).map(([field,value]) => {
    requireValue(['boolean','string','number'].includes(typeof value) && String(value).trim());
    return [field,String(value).replace(/\p{Cc}/gu,' ').slice(0,320)];
  }));
}
