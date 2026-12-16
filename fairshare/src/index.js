import api, { route, privacy } from '@forge/api';
import Resolver from '@forge/resolver';
import { kvs, WhereConditions } from '@forge/kvs';
import { summarizeContributions, PAGE_WEIGHT, AT_RISK_RATIO } from './contributions.js';
import { renderReportPage, reportPageTitle } from './report-page.js';
import { aggregatePeerReviews, findDiscrepancies, validateSubmission } from './peer.js';
import { proposeRebalance } from './rebalance.js';

// Jira names the story point field differently in team-managed vs company-managed projects.
const STORY_POINT_FIELD_NAMES = ['Story point estimate', 'Story Points'];

// Jira project keys: uppercase letters, digits, underscore. Validating keeps user input out of JQL.
const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]+$/;

// Confluence space keys are letters/digits; personal spaces start with "~". Validating keeps input out of CQL.
const SPACE_KEY_PATTERN = /^~?[A-Za-z0-9]+$/;

// Bounds the number of Confluence API calls per report; a student project space stays far below this.
const MAX_PAGES = 200;

// How many pages have their version history read at the same time; keeps reports fast without flooding the API.
const PAGE_CONCURRENCY = 5;

// Forge storage key holding the Confluence space linked to a Jira project.
// Keyed by the immutable project id, so renaming the project key keeps (and never leaks) the link.
const SPACE_KEY_PREFIX = 'confluence-space:';
const spaceStorageKey = (projectId) => `${SPACE_KEY_PREFIX}${projectId}`;

// Peer review rounds per project (newest last) and one submission per reviewer per round.
// shortcut: the round list is read-modify-written without a transaction; fine for one admin, use KVS transactions if
// several admins ever race on opening/closing rounds.
const roundsStorageKey = (projectId) => `peer-rounds:${projectId}`;
const reviewPrefix = (projectId, roundId) => `peer-review:${projectId}:${roundId}:`;
const feedbackStorageKey = (projectId, roundId, accountId) => `peer-feedback:${projectId}:${roundId}:${accountId}`;
const MAX_ROUNDS_KEPT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

// Scoring weights a project admin may choose; anything else is rejected at the trust boundary.
const PAGE_WEIGHT_OPTIONS = [0, 0.25, 0.5, 1];
const AT_RISK_RATIO_OPTIONS = [0.25, 0.5, 0.75];
const weightsStorageKey = (projectId) => `weights:${projectId}`;
// Opt-in: @-mention at-risk members in the weekly report so Confluence notifies them.
const notifyStorageKey = (projectId) => `notify-at-risk:${projectId}`;

// The weekly summary looks back one week; the project page and agent default to a 14-day sprint.
const SUMMARY_DAYS = 7;

/**
 * Finds the custom field ids that hold story points on this site, e.g. "customfield_10016".
 * Field ids differ between Jira sites, so we look them up by name instead of hard-coding them.
 */
async function findStoryPointFieldIds(client) {
  const res = await client.requestJira(route`/rest/api/3/field`);
  if (!res.ok) throw new Error(`Could not read Jira fields (HTTP ${res.status})`);
  const fields = await res.json();
  return fields.filter((f) => STORY_POINT_FIELD_NAMES.includes(f.name)).map((f) => f.id);
}

/**
 * Jira rate-limits bursts (HTTP 429); the roster's 10 parallel windows can trigger it when several reports run at once.
 * Retries a couple of times, waiting what Retry-After asks (capped, so a resolver never nears its time limit).
 */
async function withRetryOn429(request, attempts = 3) {
  for (let i = 1; ; i++) {
    const res = await request();
    if (res.status !== 429 || i >= attempts) return res;
    const seconds = Number(res.headers?.get?.('Retry-After'));
    await new Promise((r) => setTimeout(r, Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 500 * i, 3000) + Math.random() * 250)); // jitter: parallel windows must not retry in lockstep
  }
}

/**
 * Loads the team roster: human users who can be assigned issues in the project.
 * Without a roster, a member who completed nothing would simply be missing from the report.
 */
async function getProjectRoster(client, projectKey) {
  // Jira filters each window of 100 site users AFTER paging, so a short or empty page does not mean "no more members".
  // It also only looks at the first 1,000 site users, so we read all 10 windows in parallel.
  const windows = await Promise.all(
    Array.from({ length: 10 }, async (_, i) => {
      const res = await withRetryOn429(() => client
        .requestJira(route`/rest/api/3/user/assignable/search?project=${projectKey}&startAt=${i * 100}&maxResults=100`));
      if (!res.ok) throw new Error(`Could not read project members (HTTP ${res.status})`);
      return res.json();
    }),
  );
  // accountType "atlassian" filters out app and bot users.
  const roster = windows.flat().filter((u) => u.accountType === 'atlassian' && u.active);
  // shortcut: sites with more than 1,000 users may have members beyond the window; surfaced as a warning, upgrade to project role lookup if that happens.
  return { roster, mayBeIncomplete: await siteHasOver1000Users(client) };
}

/**
 * Checks the UNFILTERED user list for a 1,001st user. If the check itself fails we assume "yes",
 * so the report errs on the side of warning rather than silently presenting partial shares.
 */
async function siteHasOver1000Users(client) {
  try {
    const res = await client.requestJira(route`/rest/api/3/users/search?startAt=1000&maxResults=1`);
    if (!res.ok) return true;
    return (await res.json()).length > 0;
  } catch (err) {
    // This is only a warning probe, so a network or parsing error must not abort the whole report.
    console.warn('User count probe failed', err);
    return true;
  }
}

/**
 * Loads every issue that matches the JQL, following Jira's nextPageToken pagination.
 * Interactive callers pass api.asUser(), so a person only ever sees issues they are allowed to see.
 */
async function searchAllIssues(client, jql, fields) {
  const issues = [];
  let nextPageToken;
  do {
    const res = await client.requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, fields, maxResults: 100, nextPageToken }),
    });
    if (!res.ok) throw new Error(`Jira search failed (HTTP ${res.status}): ${await res.text()}`);
    const page = await res.json();
    issues.push(...page.issues);
    nextPageToken = page.isLast ? undefined : page.nextPageToken;
  } while (nextPageToken);
  return issues;
}

/** Extracts the `cursor` query parameter from a Confluence v2 `_links.next` URL. */
function nextCursor(nextLink) {
  return nextLink ? new URL(nextLink, 'https://x').searchParams.get('cursor') : null;
}

/**
 * Lists who created or edited which Confluence pages in a space during the window.
 * Returns one entry per (author, page) and whether the page list was cut at MAX_PAGES.
 * `excludedPageIds` are pages that are not team work (the space homepage, FairShare's own report page).
 */
async function getPageEdits(client, spaceKey, days, excludedPageIds = new Set()) {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const cql = `space = "${spaceKey}" AND type = page AND lastmodified >= now("-${days}d")`;

  // 1. Pages touched in the window, via CQL search (v1 API; v2 has no date filter).
  const pages = [];
  for (let start = 0; pages.length < MAX_PAGES; start += 50) {
    const res = await client
      .requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=50&start=${start}`);
    if (!res.ok) throw new Error(`Confluence search failed (HTTP ${res.status})`);
    const body = await res.json();
    pages.push(
      ...body.results
        .filter((r) => r.content?.id && !excludedPageIds.has(String(r.content.id)))
        .map((r) => ({ id: r.content.id, title: r.content.title })),
    );
    if (!body._links?.next || body.results.length === 0) break;
  }
  const truncated = pages.length >= MAX_PAGES;

  // 2. For each page, the authors of versions saved inside the window (newest first, so we can stop early).
  const edits = [];
  const readPageVersions = async (page) => {
    let cursor = null;
    let reachedOlder = false;
    do {
      const res = cursor
        ? await client.requestConfluence(route`/wiki/api/v2/pages/${page.id}/versions?sort=-modified-date&limit=50&cursor=${cursor}`)
        : await client.requestConfluence(route`/wiki/api/v2/pages/${page.id}/versions?sort=-modified-date&limit=50`);
      // The title is logged but kept out of the message: messages can end up in the published report.
      if (!res.ok) {
        console.warn(`Could not read versions of page ${page.id} "${page.title}"`);
        throw new Error(`Could not read Confluence page history (HTTP ${res.status})`);
      }
      const body = await res.json();
      for (const version of body.results) {
        if (Date.parse(version.createdAt) < since) {
          reachedOlder = true;
          break;
        }
        edits.push({ authorId: version.authorId, pageId: page.id, title: page.title });
      }
      cursor = reachedOlder ? null : nextCursor(body._links?.next);
    } while (cursor);
  };
  // Pages are read in small parallel batches; versions within one page stay sequential because of cursor paging.
  const selected = pages.slice(0, MAX_PAGES);
  for (let i = 0; i < selected.length; i += PAGE_CONCURRENCY) {
    await Promise.all(selected.slice(i, i + PAGE_CONCURRENCY).map(readPageVersions));
  }
  return { edits, truncated };
}

/** Resolves a project key to its immutable numeric id (the Rovo action only knows the key). */
async function getProjectId(client, projectKey) {
  const res = await client.requestJira(route`/rest/api/3/project/${projectKey}`);
  if (!res.ok) throw new Error(`Could not read project ${projectKey} (HTTP ${res.status})`);
  return (await res.json()).id;
}

/** Looks up a Confluence space ({ id, homepageId, ... }) by key; returns null when the caller cannot see it. */
async function getSpace(client, spaceKey) {
  const res = await client.requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}`);
  if (!res.ok) return null;
  return (await res.json()).results?.[0] ?? null;
}

const getSpaceId = async (client, spaceKey) => (await getSpace(client, spaceKey))?.id ?? null;

/**
 * Reads a project's FairShare settings: { spaceKey, ownerAccountId }.
 * Early versions stored only the space key as a string, so that shape is upgraded on read.
 */
async function getSettings(projectId) {
  const value = await kvs.get(spaceStorageKey(projectId));
  return typeof value === 'string' ? { spaceKey: value } : (value ?? null);
}

// The report page id lives under its own key, per project AND space: relinking to another space starts a new page,
// re-saving the same space keeps it, and a slow publish can never overwrite the link settings themselves.
const reportPageStorageKey = (projectId, spaceKey) => `report-page:${projectId}:${spaceKey}`;

/**
 * Writes the report to the project's own report page, creating it the first time and updating it afterwards
 * (Confluence keeps every previous week in the page history). The page id is remembered, so a page that a human
 * happens to give the same title is never overwritten.
 */
async function upsertReportPage(client, projectId, spaceKey, projectKey, storageBody) {
  const title = reportPageTitle(projectKey);
  const body = { representation: 'storage', value: storageBody };
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  const spaceId = await getSpaceId(client, spaceKey);
  if (!spaceId) throw new Error(`Confluence space "${spaceKey}" was not found or is not accessible`);

  const pageKey = reportPageStorageKey(projectId, spaceKey);
  const pageId = await kvs.get(pageKey);
  if (pageId) {
    const current = await client.requestConfluence(route`/wiki/api/v2/pages/${pageId}`);
    if (!current.ok && current.status !== 404) throw new Error(`Could not read the report page (HTTP ${current.status})`);
    const page = current.ok ? await current.json() : null;
    // Only update the page while it still sits in the linked space; a page moved elsewhere is left alone.
    if (page && String(page.spaceId) === String(spaceId)) {
      const res = await client.requestConfluence(route`/wiki/api/v2/pages/${page.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ id: page.id, status: 'current', title, body, version: { number: page.version.number + 1 } }),
      });
      if (!res.ok) throw new Error(`Could not update the report page (HTTP ${res.status})`);
      return { title, webui: (await res.json())._links?.webui ?? null };
    }
  }

  const res = await client.requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ spaceId, status: 'current', title, body }),
  });
  // Confluence rejects a duplicate title in the same space, which is exactly what protects a human page of that name.
  if (!res.ok) throw new Error(`Could not create the report page "${title}" (HTTP ${res.status})`);
  const page = await res.json();
  await kvs.set(pageKey, page.id);
  return { title, webui: page._links?.webui ?? null };
}

/**
 * Publishes the weekly report of one project to its linked Confluence space.
 * `client` acts as a real person (the admin who linked the space), so Jira and Confluence permissions,
 * including who may write to the space, are enforced by the products themselves.
 */
async function publishReport(client, projectId, projectKey) {
  const settings = await getSettings(projectId);
  if (!settings?.spaceKey) return { skipped: true };
  const report = await buildReport(client, projectKey, SUMMARY_DAYS);
  if (report.error) throw new Error(report.error);
  const mentionAtRisk = (await kvs.get(notifyStorageKey(projectId))) === true;
  return upsertReportPage(client, projectId, settings.spaceKey, report.projectKey, renderReportPage(report, new Date(), { mentionAtRisk }));
}

/**
 * Scheduled trigger (weekly): posts a report for every project that has a linked Confluence space,
 * acting as the admin who linked it (offline user impersonation). One failing project does not stop the others.
 */
export async function weeklySummary() {
  let cursor;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(SPACE_KEY_PREFIX)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    for (const { key, value } of page.results) {
      const projectId = key.slice(SPACE_KEY_PREFIX.length);
      // Links saved before owners were recorded have nobody to act as; they publish only via "Publish report now".
      if (!value?.ownerAccountId) continue;
      try {
        const client = api.asUser(value.ownerAccountId);
        const res = await client.requestJira(route`/rest/api/3/project/${projectId}`);
        if (!res.ok) throw new Error(`Could not read project ${projectId} (HTTP ${res.status})`);
        const result = await publishReport(client, projectId, (await res.json()).key);
        console.log(`Weekly summary for project ${projectId}`, result);
      } catch (err) {
        console.error(`Weekly summary failed for project ${projectId}`, err);
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
}

// --- Personal data reporting (Atlassian user privacy guidelines) ----------------------------------------------------

// Fallback "last updated" time for stored accounts that carry no timestamp of their own.
const EPOCH = '2026-01-01T00:00:00.000Z';

/** Reads every stored key with one of the given prefixes, following KVS cursors. */
async function readAll(prefix) {
  const out = [];
  let cursor;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

const earlier = (a, b) => (!a ? b : !b ? a : a < b ? a : b);
// Keys look like `peer-review:{projectId}:{roundId}:{accountId}`; account ids can contain ':' themselves.
const accountOf = (key) => key.split(':').slice(3).join(':');

/** Runs one clean-up step; a failure is logged and the remaining steps still run. */
async function attempt(label, fn) {
  try {
    await fn();
  } catch (err) {
    console.error(`personalDataReport: ${label} failed`, err);
  }
}

/**
 * Scheduled trigger (weekly): reports every account id FairShare stores to Atlassian and acts on the answer.
 * - closed: the account is removed from FairShare's storage (link owner, frozen results, raw ratings, feedback).
 *   Confluence report pages already published are product content and are not changed.
 * - updated: display names kept in frozen results are refreshed.
 * Runs as the app because no user is present; it only reads users' public display names.
 * shortcut: records are re-read just before each write, which narrows but does not remove the race with a user
 * editing the same record at that moment; move to KVS transactions if that ever matters in practice.
 */
export async function personalDataReport() {
  const [links, rounds, reviews, feedback] = await Promise.all([
    readAll(SPACE_KEY_PREFIX),
    readAll('peer-rounds:'),
    readAll('peer-review:'),
    readAll('peer-feedback:'),
  ]);

  // For each account, the OLDEST time we last fetched data about it: Atlassian then flags anything changed since.
  const seen = new Map();
  const note = (accountId, at) => accountId && seen.set(accountId, earlier(seen.get(accountId), at ?? EPOCH));
  for (const { value } of links) if (value?.ownerAccountId) note(value.ownerAccountId, value.linkedAt);
  for (const { value } of rounds) {
    for (const r of value ?? []) for (const m of r.results?.members ?? []) note(m.accountId, m.nameFetchedAt ?? r.closedAt);
  }
  for (const { key, value } of reviews) {
    note(accountOf(key), value?.submittedAt);
    for (const target of Object.keys(value?.ratings ?? {})) note(target, value?.submittedAt);
  }
  for (const { key } of feedback) note(accountOf(key));
  if (!seen.size) return;

  const updates = await privacy.reportPersonalData([...seen].map(([accountId, updatedAt]) => ({ accountId, updatedAt })));
  const closed = new Set(updates.filter((u) => u.status === 'closed').map((u) => u.accountId));
  const updated = updates.filter((u) => u.status === 'updated').map((u) => u.accountId);

  // 1. Erase closed accounts first, record by record, so one failure cannot block the rest.
  for (const { key } of links) {
    await attempt(`link ${key}`, async () => {
      const value = await kvs.get(key);
      if (!closed.has(value?.ownerAccountId)) return;
      // Without an owner the weekly report has nobody to act as and stops; the link itself is not personal data.
      const { ownerAccountId, ...rest } = value;
      await kvs.set(key, rest);
    });
  }
  for (const { key } of reviews) {
    await attempt(`review ${key}`, async () => {
      if (closed.has(accountOf(key))) return kvs.delete(key);
      const value = await kvs.get(key);
      const gone = Object.keys(value?.ratings ?? {}).filter((id) => closed.has(id));
      if (!gone.length) return;
      const ratings = { ...value.ratings };
      const comments = { ...value.comments };
      for (const id of gone) {
        delete ratings[id];
        delete comments[id];
      }
      await kvs.set(key, { ...value, ratings, comments });
    });
  }
  for (const { key } of feedback) {
    if (closed.has(accountOf(key))) await attempt(`feedback ${key}`, () => kvs.delete(key));
  }

  // 2. Fresh display names for updated accounts (each lookup on its own; failures are logged and retried next week).
  const names = new Map();
  for (const accountId of updated) {
    await attempt(`user lookup ${accountId}`, async () => {
      const res = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      names.set(accountId, (await res.json()).displayName);
    });
  }

  // 3. Frozen results: replace closed members, refresh renamed ones, and remember when names were fetched.
  const now = new Date().toISOString();
  for (const { key } of rounds) {
    await attempt(`rounds ${key}`, async () => {
      const value = (await kvs.get(key)) ?? [];
      let changed = false;
      const next = value.map((r) => {
        if (!r.results) return r;
        const members = r.results.members.map((m) => {
          if (closed.has(m.accountId)) {
            changed = true;
            return { accountId: null, name: 'Former member', averages: null, overall: null, flag: null };
          }
          if (names.has(m.accountId)) {
            changed = true;
            return { ...m, name: names.get(m.accountId), nameFetchedAt: now };
          }
          return m;
        });
        return { ...r, results: { ...r.results, members } };
      });
      if (changed) await kvs.set(key, next);
    });
  }
  console.log(`Personal data report: ${seen.size} accounts, ${closed.size} closed, ${updated.length} updated`);
}

/** True when the current user may administer the Jira project (used to guard settings changes). */
async function canAdministerProject(projectKey) {
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS`);
  if (!res.ok) return false;
  const body = await res.json();
  return body.permissions?.ADMINISTER_PROJECTS?.havePermission === true;
}

/** Loads every submission of a round; the reviewer id comes from the storage key, which only the backend writes. */
async function loadSubmissions(projectId, roundId) {
  const prefix = reviewPrefix(projectId, roundId);
  const submissions = [];
  let cursor;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    submissions.push(...page.results.map(({ key, value }) => ({ ...value, reviewerId: key.slice(prefix.length) })));
    cursor = page.nextCursor;
  } while (cursor);
  return submissions;
}

/**
 * Results of the most recently closed peer review round. They were frozen when the round closed, so later roster
 * changes or late writes can never shift the numbers (and comparing versions can never reveal a single rating).
 * Open rounds are never shown: live averages would let people work out who rated whom.
 */
async function buildPeerReview(projectId) {
  const rounds = (await kvs.get(roundsStorageKey(projectId))) ?? [];
  const round = rounds.filter((r) => r.status === 'closed').at(-1);
  if (!round?.results) return null;
  return { round: { name: round.name, closedAt: round.closedAt, periodDays: round.results.periodDays }, members: round.results.members };
}

/**
 * Builds the contribution report for one Jira project over the last N days.
 * Shared by the Rovo action, the project page and the weekly summary, so they always agree.
 * `client` is api.asUser() for the person asking, or api.asUser(accountId) for the weekly job acting as the linking admin.
 */
async function buildReport(client, rawProjectKey, rawDays) {
  // Project keys are uppercase letters/digits; validating here keeps user input out of the JQL string.
  const projectKey = String(rawProjectKey ?? '').trim().toUpperCase();
  if (!PROJECT_KEY_PATTERN.test(projectKey)) {
    return { error: `"${rawProjectKey}" is not a valid Jira project key (example: FS).` };
  }
  const days = Number.isInteger(rawDays) && rawDays > 0 ? rawDays : 14;

  try {
    const [pointFieldIds, { roster, mayBeIncomplete }] = await Promise.all([
      findStoryPointFieldIds(client),
      getProjectRoster(client, projectKey),
    ]);
    // statusCategoryChangedDate catches issues moved to Done even when the workflow never sets a resolution.
    const jql = `project = "${projectKey}" AND statusCategory = Done AND statusCategoryChangedDate >= -${days}d`;
    const rawIssues = await searchAllIssues(client, jql, ['assignee', ...pointFieldIds]);

    // Reduce Jira's verbose issue objects to the small shape the scoring logic needs.
    const issues = rawIssues.map((issue) => ({
      key: issue.key,
      assignee: issue.fields.assignee,
      points: pointFieldIds.map((id) => issue.fields[id]).find((v) => typeof v === 'number') ?? null,
    }));

    // Tell the agent when the metric degrades to "1 point per issue", so it never presents counts as story points.
    const warnings = [];
    if (!pointFieldIds.length) {
      warnings.push(`No story point field (${STORY_POINT_FIELD_NAMES.join(' / ')}) found on this site; every issue counted as 1 point.`);
    }
    if (mayBeIncomplete) {
      warnings.push('This site has over 1,000 users; some project members may be missing from the report.');
    }

    // Confluence is optional: a missing link or an unreadable space degrades to a warning, never a failed report.
    let spaceKey = null;
    let pageEdits = [];
    let linkLoaded = true;
    let neverLinked = false;
    let projectId = null;
    try {
      projectId = await getProjectId(client, projectKey);
      const settings = await getSettings(projectId);
      neverLinked = settings === null;
      spaceKey = settings?.spaceKey ?? null;
    } catch (err) {
      linkLoaded = false;
      console.warn('Reading the Confluence link failed', err);
      warnings.push(`The linked Confluence space could not be loaded (${err.message}); documentation is not counted.`);
    }
    // Forge keeps storage per installation, so a link saved from the Jira page may be invisible when the same tools run
    // through another installation (e.g. MCP). A space with the project's own key is then the obvious team space.
    if (neverLinked) {
      try {
        if (await getSpace(client, projectKey)) {
          spaceKey = projectKey;
          warnings.push(`No linked Confluence space found here, so the space with the project's key (${projectKey}) is used.`);
        }
      } catch (err) {
        console.warn('Looking up a same-key Confluence space failed', err);
      }
    }
    if (!spaceKey) {
      if (linkLoaded) warnings.push('No Confluence space linked to this project yet, so documentation is not counted.');
    } else {
      try {
        // The space homepage is created with the space, and the report page is written by FairShare itself:
        // neither is team work, so neither may earn documentation points.
        const [space, reportPageId] = await Promise.all([
          getSpace(client, spaceKey),
          kvs.get(reportPageStorageKey(projectId, spaceKey)),
        ]);
        // Without the space we cannot tell its homepage apart, so documentation is skipped (with a warning) instead.
        if (!space) throw new Error('space details unavailable');
        const excluded = new Set([space.homepageId, reportPageId].filter(Boolean).map(String));
        const result = await getPageEdits(client, spaceKey, days, excluded);
        pageEdits = result.edits;
        if (result.truncated) {
          warnings.push(`Only the ${MAX_PAGES} most relevant Confluence pages were counted.`);
        }
      } catch (err) {
        console.warn('Confluence read failed', err);
        warnings.push(`Confluence space "${spaceKey}" could not be read (${err.message}); documentation is not counted.`);
      }
    }
    let weights = { pageWeight: PAGE_WEIGHT, atRiskRatio: AT_RISK_RATIO };
    if (projectId) {
      try {
        const stored = (await kvs.get(weightsStorageKey(projectId))) ?? {};
        // Only values from the allowed lists are trusted; anything else falls back to the default with a warning.
        if (PAGE_WEIGHT_OPTIONS.includes(stored.pageWeight)) weights.pageWeight = stored.pageWeight;
        if (AT_RISK_RATIO_OPTIONS.includes(stored.atRiskRatio)) weights.atRiskRatio = stored.atRiskRatio;
        if (('pageWeight' in stored && weights.pageWeight !== stored.pageWeight) || ('atRiskRatio' in stored && weights.atRiskRatio !== stored.atRiskRatio)) {
          warnings.push('Stored scoring weights were invalid; default weights were used.');
        }
      } catch (err) {
        console.warn('Reading weights failed', err);
        warnings.push('Custom scoring weights could not be loaded; default weights were used.');
      }
    }
    const summary = summarizeContributions(issues, roster, pageEdits, weights);

    // Peer review is optional too: without a closed round, or on a storage error, the report still stands.
    let peerReview = null;
    if (projectId) {
      try {
        peerReview = await buildPeerReview(projectId);
      } catch (err) {
        console.warn('Peer review read failed', err);
        warnings.push('Peer review results could not be loaded.');
      }
    }
    return { projectKey, days, spaceKey, weights, storyPointField: pointFieldIds.length > 0, warnings, ...summary, peerReview };
  } catch (err) {
    console.error('buildReport failed', err);
    return { error: err.message };
  }
}

/**
 * Suggests a fairer split of the project's open issues (nothing is changed in Jira).
 * Loads = points completed in the window (the contribution report) + points of open issues each member holds.
 */
async function suggestRebalance(client, rawProjectKey, rawDays) {
  const report = await buildReport(client, rawProjectKey, rawDays);
  if (report.error) return report;
  try {
    const pointFieldIds = await findStoryPointFieldIds(client);
    const jql = `project = "${report.projectKey}" AND statusCategory != Done`;
    const raw = await searchAllIssues(client, jql, ['summary', 'assignee', ...pointFieldIds]);
    const openIssues = raw.map((issue) => ({
      key: issue.key,
      summary: issue.fields.summary,
      assigneeId: issue.fields.assignee?.accountId ?? null,
      points: pointFieldIds.map((id) => issue.fields[id]).find((v) => typeof v === 'number') ?? null,
    }));
    return {
      projectKey: report.projectKey,
      days: report.days,
      warnings: report.warnings,
      openIssues: openIssues.length,
      ...proposeRebalance(report.members, openIssues),
    };
  } catch (err) {
    console.error('suggestRebalance failed', err);
    return { error: err.message };
  }
}

/**
 * Assigns one open issue of the project to one project member, as the person asking (Jira checks their
 * "Assign issues" permission). Every input is validated, so a confused agent cannot assign work elsewhere.
 */
async function assignIssue(client, rawProjectKey, rawIssueKey, accountId) {
  const projectKey = String(rawProjectKey ?? '').trim().toUpperCase();
  const issueKey = String(rawIssueKey ?? '').trim().toUpperCase();
  if (!PROJECT_KEY_PATTERN.test(projectKey) || !new RegExp(`^${projectKey}-\\d+$`).test(issueKey)) {
    return { error: `"${rawIssueKey}" is not an issue of project ${rawProjectKey}.` };
  }
  try {
    const issueRes = await client.requestJira(route`/rest/api/3/issue/${issueKey}?fields=project,status,assignee`);
    if (!issueRes.ok) return { error: `Issue ${issueKey} could not be read (HTTP ${issueRes.status}).` };
    const issue = await issueRes.json();
    if (issue.fields.project?.key !== projectKey) return { error: `${issueKey} does not belong to project ${projectKey}.` };
    if (issue.fields.status?.statusCategory?.key === 'done') return { error: `${issueKey} is already done.` };
    const { roster } = await getProjectRoster(client, projectKey);
    const member = roster.find((u) => u.accountId === accountId);
    if (!member) return { error: 'That person is not an assignable member of this project.' };
    const res = await client.requestJira(route`/rest/api/3/issue/${issueKey}/assignee`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId }),
    });
    if (!res.ok) return { error: `Jira refused the assignment (HTTP ${res.status}); you may lack the "Assign issues" permission.` };
    return { ok: true, issueKey, assignee: member.displayName, previousAssignee: issue.fields.assignee?.displayName ?? null };
  } catch (err) {
    console.error('assignIssue failed', err);
    return { error: err.message };
  }
}

/** Rovo / MCP tool: proposes who should take which open issue for a fairer split. Changes nothing. */
export async function suggestRebalanceAction(payload) {
  return suggestRebalance(api.asUser(), payload.projectKey, payload.days);
}

/** Rovo / MCP tool: assigns one issue after the user confirmed a suggestion. */
export async function assignIssueAction(payload) {
  return assignIssue(api.asUser(), payload.projectKey, payload.issueKey, payload.assigneeAccountId);
}

/**
 * Rovo action: the agent receives the JSON report and explains it to the user in plain language.
 */
export async function getContributionReport(payload) {
  return buildReport(api.asUser(), payload.projectKey, payload.days);
}

/**
 * Rovo / MCP tool: one member's numbers, matched by account id or (part of) their display name.
 * The whole report is built so the member's share is measured against the same team as everywhere else.
 */
export async function getMemberSummary(payload) {
  const report = await buildReport(api.asUser(), payload.projectKey, payload.days);
  if (report.error) return report;
  const wanted = String(payload.member ?? '').trim();
  if (!wanted) return { error: 'Say which member, by name or account id.' };
  // An exact account id wins; only otherwise fall back to a case-insensitive name match.
  const byId = report.members.filter((m) => m.accountId === wanted);
  const matches = byId.length ? byId : report.members.filter((m) => m.name.toLowerCase().includes(wanted.toLowerCase()));
  if (matches.length !== 1) {
    return { error: matches.length ? `"${payload.member}" matches several members: ${matches.map((m) => m.name).join(', ')}.` : `No member matches "${payload.member}".` };
  }
  const peer = report.peerReview?.members.find((m) => m.accountId === matches[0].accountId) ?? null;
  return { projectKey: report.projectKey, days: report.days, weights: report.weights, warnings: report.warnings, member: matches[0], peerReview: peer && { round: report.peerReview.round, ...peer } };
}

/** Rovo / MCP tool: only the members currently flagged as at risk, with the numbers behind each flag. */
export async function listAtRiskMembers(payload) {
  const report = await buildReport(api.asUser(), payload.projectKey, payload.days);
  if (report.error) return report;
  return {
    projectKey: report.projectKey,
    days: report.days,
    weights: report.weights,
    warnings: report.warnings,
    totalPoints: report.totalPoints,
    teamSize: report.members.length,
    atRisk: report.members.filter((m) => m.atRisk),
  };
}

/**
 * Backend for the FairShare project page. The page can only ask about the project it is opened in,
 * because the key comes from Forge's trusted context, not from the browser payload.
 */
const resolver = new Resolver();
resolver.define('getReport', ({ payload, context }) => buildReport(api.asUser(), context.extension.project.key, payload?.days));

// Rebalancing from the project page: the project always comes from Forge's context.
resolver.define('getRebalance', ({ payload, context }) => suggestRebalance(api.asUser(), context.extension.project.key, payload?.days));
resolver.define('assignIssue', ({ payload, context }) =>
  assignIssue(api.asUser(), context.extension.project.key, payload?.issueKey, payload?.accountId),
);

// --- Lecturer overview (jira:globalPage): every team project the viewer can browse ----------------------------------

// Projects the viewer can browse, optionally filtered by name/key text (Jira does the permission filtering).
resolver.define('listProjects', async ({ payload }) => {
  const query = String(payload?.query ?? '').trim().slice(0, 50);
  const res = await api
    .asUser()
    // action=browse: only projects the viewer can actually browse, not ones they merely administer.
    .requestJira(route`/rest/api/3/project/search?query=${query}&maxResults=50&orderBy=key&action=browse`);
  if (!res.ok) return { error: `Could not list projects (HTTP ${res.status})` };
  const body = await res.json();
  return {
    projects: body.values.map((p) => ({ id: p.id, key: p.key, name: p.name })),
    // shortcut: shows the first 50 matches; a lecturer with more teams narrows them with the search box.
    more: !body.isLast,
  };
});

// One team's headline numbers, computed with the viewer's own permissions. Called once per project by the page,
// so each call stays within the resolver time limit.
resolver.define('getTeamSummary', async ({ payload }) => {
  const report = await buildReport(api.asUser(), payload?.projectKey, payload?.days);
  if (report.error) return { projectKey: payload?.projectKey, error: report.error };
  return {
    projectKey: report.projectKey,
    members: report.members.length,
    totalPoints: report.totalPoints,
    atRisk: report.members.filter((m) => m.atRisk).map((m) => m.name),
    discrepancies: report.peerReview?.members.filter((m) => m.flag).length ?? 0,
    warnings: report.warnings,
  };
});

// Tells the page whether to show the settings form (project admins only) and the current opt-ins.
resolver.define('getSettings', async ({ context }) => ({
  canConfigure: await canAdministerProject(context.extension.project.key),
  notifyAtRisk: (await kvs.get(notifyStorageKey(context.extension.project.id))) === true,
}));

// Turns @-mention notifications for at-risk members in the weekly report on or off (project admins only).
resolver.define('setNotifyAtRisk', async ({ payload, context }) => {
  const { key, id } = context.extension.project;
  if (!(await canAdministerProject(key))) return { error: 'Only project admins can change notifications.' };
  if (typeof payload?.enabled !== 'boolean') return { error: 'Choose on or off.' };
  await kvs.set(notifyStorageKey(id), payload.enabled);
  return { enabled: payload.enabled };
});

// Links (or unlinks, with an empty key) a Confluence space to this project. Only project admins may change it,
// because the link decides whose documentation counts for the whole team.
resolver.define('setSpaceKey', async ({ payload, context }) => {
  const { key: projectKey, id: projectId } = context.extension.project;
  if (!(await canAdministerProject(projectKey))) {
    return { error: 'Only project admins can change the linked Confluence space.' };
  }
  const spaceKey = String(payload?.spaceKey ?? '').trim();
  if (!spaceKey) {
    // Kept as an explicit "unlinked" record, so the same-key fallback in buildReport does not relink it.
    await kvs.set(spaceStorageKey(projectId), { spaceKey: null, unlinkedAt: new Date().toISOString() });
    return { spaceKey: null };
  }
  if (!SPACE_KEY_PATTERN.test(spaceKey)) {
    return { error: `"${spaceKey}" is not a valid Confluence space key.` };
  }
  if (!(await getSpaceId(api.asUser(), spaceKey))) {
    return { error: `Confluence space "${spaceKey}" was not found, or you do not have access to it.` };
  }
  // The linking admin becomes the person the weekly job acts as; a new link starts a new report page.
  await kvs.set(spaceStorageKey(projectId), { spaceKey, ownerAccountId: context.accountId, linkedAt: new Date().toISOString() });
  return { spaceKey };
});

// Sets this project's scoring weights (project admins only). Values must come from the allowed option lists.
resolver.define('setWeights', async ({ payload, context }) => {
  const { key, id } = context.extension.project;
  if (!(await canAdministerProject(key))) return { error: 'Only project admins can change scoring weights.' };
  // No Number() coercion: null, '' or [] must not silently become 0.
  const { pageWeight, atRiskRatio } = payload ?? {};
  if (!PAGE_WEIGHT_OPTIONS.includes(pageWeight) || !AT_RISK_RATIO_OPTIONS.includes(atRiskRatio)) {
    return { error: 'Choose one of the offered values.' };
  }
  await kvs.set(weightsStorageKey(id), { pageWeight, atRiskRatio });
  return { pageWeight, atRiskRatio };
});

// Posts this week's report right away (project admins only), instead of waiting for the weekly trigger.
resolver.define('publishNow', async ({ context }) => {
  if (!(await canAdministerProject(context.extension.project.key))) {
    return { error: 'Only project admins can publish the report.' };
  }
  try {
    const { id, key } = context.extension.project;
    const result = await publishReport(api.asUser(), id, key);
    return result.skipped ? { error: 'Link a Confluence space first.' } : result;
  } catch (err) {
    console.error('publishNow failed', err);
    return { error: err.message };
  }
});
/** The roster and the caller's place in it, for peer review checks. */
async function getMembership(projectKey, accountId) {
  const { roster } = await getProjectRoster(api.asUser(), projectKey);
  return { roster, isMember: roster.some((u) => u.accountId === accountId) };
}

// Everything the peer review section needs: current round, whether the caller may review or manage, and whom to rate.
resolver.define('getPeerState', async ({ context }) => {
  const { key, id } = context.extension.project;
  const [rounds, canManage, { roster, isMember }] = await Promise.all([
    kvs.get(roundsStorageKey(id)),
    canAdministerProject(key),
    getMembership(key, context.accountId),
  ]);
  const round = rounds?.at(-1) ?? null;
  const mine = round?.status === 'open' && isMember ? await kvs.get(`${reviewPrefix(id, round.id)}${context.accountId}`) : null;
  // Written comments go only to the person they are about, from the last closed round.
  const lastClosed = (rounds ?? []).filter((r) => r.status === 'closed').at(-1);
  const feedback = (await kvs.get(feedbackStorageKey(id, lastClosed?.id ?? '-', context.accountId))) ?? [];
  return {
    round: round && { id: round.id, name: round.name, status: round.status },
    feedbackForMe: lastClosed ? { roundName: lastClosed.name, comments: feedback } : null,
    canManage,
    isMember,
    teammates: roster.filter((u) => u.accountId !== context.accountId).map((u) => ({ accountId: u.accountId, name: u.displayName })),
    mySubmission: mine ? { ratings: mine.ratings, comments: mine.comments } : null,
    // Deleting results is offered only when every round is closed (see deletePeerResults).
    canDeleteResults: canManage && (rounds ?? []).length > 0 && rounds.every((r) => r.status === 'closed'),
  };
});

// Saves (or replaces) the caller's own ratings in the open round. The reviewer is always the logged-in user.
resolver.define('submitPeerReview', async ({ payload, context }) => {
  const { key, id } = context.extension.project;
  try {
    const round = ((await kvs.get(roundsStorageKey(id))) ?? []).at(-1);
    if (round?.status !== 'open') return { error: 'There is no open peer review round.' };
    // A form left open from an earlier round must not silently land in the next one.
    if (payload?.roundId !== round.id) return { error: 'This review round has changed. Reload the page and review again.' };
    const { roster, isMember } = await getMembership(key, context.accountId);
    if (!isMember) return { error: 'Only project members can review teammates.' };
    const clean = validateSubmission(payload?.submission, context.accountId, roster.map((u) => u.accountId));
    const reviewKey = `${reviewPrefix(id, round.id)}${context.accountId}`;
    await kvs.set(reviewKey, { ...clean, submittedAt: new Date().toISOString() });
    // The round may have closed (and its data been deleted) while this request ran; never leave ratings behind then.
    const now = ((await kvs.get(roundsStorageKey(id))) ?? []).at(-1);
    if (now?.id !== round.id || now.status !== 'open') {
      await kvs.delete(reviewKey);
      return { error: 'This review round closed before your review was saved.' };
    }
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

/** Deletes every stored key starting with `prefix`; throws if keys are still found after 50 passes. */
async function purgeByPrefix(prefix) {
  // Deleting shrinks the result set, so re-query from the start until nothing with this prefix is left.
  let left = true;
  for (let pass = 0; pass < 50 && left; pass++) {
    const { results } = await kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100).getMany();
    left = results.length > 0;
    await Promise.all(results.map(({ key }) => kvs.delete(key)));
  }
  if (left) throw new Error(`stored data under ${prefix} could not all be deleted`);
}

/** Deletes a round's stored feedback and any raw ratings left behind. */
async function purgeRoundStorage(projectId, roundId) {
  await purgeByPrefix(`peer-feedback:${projectId}:${roundId}:`);
  await purgeByPrefix(reviewPrefix(projectId, roundId));
}

// Opens a new round (project admins only). Only one round can be open at a time.
resolver.define('openPeerRound', async ({ payload, context }) => {
  const { key, id } = context.extension.project;
  if (!(await canAdministerProject(key))) return { error: 'Only project admins can open a review round.' };
  const name = String(payload?.name ?? '').trim();
  if (!name || name.length > 60) return { error: 'Give the round a name of up to 60 characters, e.g. "Sprint 1".' };
  const rounds = (await kvs.get(roundsStorageKey(id))) ?? [];
  // A round that is open or still being closed blocks a new one.
  if (rounds.length && rounds.at(-1).status !== 'closed') return { error: 'Close the current round first.' };
  const round = { id: Date.now().toString(36), name, status: 'open', openedAt: new Date().toISOString() };
  const all = [...rounds, round];
  await kvs.set(roundsStorageKey(id), all.slice(-MAX_ROUNDS_KEPT));
  // Rounds that fall off the list take their stored feedback and any leftover raw ratings with them.
  for (const dropped of all.slice(0, -MAX_ROUNDS_KEPT)) {
    try {
      await purgeRoundStorage(id, dropped.id);
    } catch (err) {
      console.error('openPeerRound: clean-up of an old round failed', err);
    }
  }
  return { ok: true };
});

// Closes the open round (project admins only) and freezes its results:
// - averages over the roster at closing time, compared with contribution over the round's own period;
// - each member's comments stored for that member alone;
// - the raw submissions deleted, so individual ratings no longer exist anywhere.
resolver.define('closePeerRound', async ({ context }) => {
  const { key, id } = context.extension.project;
  if (!(await canAdministerProject(key))) return { error: 'Only project admins can close a review round.' };
  const rounds = (await kvs.get(roundsStorageKey(id))) ?? [];
  const round = rounds.at(-1);
  if (round?.status !== 'open') return { error: 'There is no open round to close.' };

  // Mark closed first, so submissions arriving from now on are rejected.
  const closedAt = new Date().toISOString();
  rounds[rounds.length - 1] = { ...round, status: 'closing', closedAt };
  await kvs.set(roundsStorageKey(id), rounds);

  try {
    const periodDays = Math.max(1, Math.ceil((Date.parse(closedAt) - Date.parse(round.openedAt)) / DAY_MS));
    const report = await buildReport(api.asUser(), key, periodDays);
    if (report.error) throw new Error(report.error);
    const { roster } = await getProjectRoster(api.asUser(), key);
    const submissions = await loadSubmissions(id, round.id);
    const aggregates = aggregatePeerReviews(submissions, roster);
    const flags = findDiscrepancies(report.members, aggregates);

    for (const [accountId, agg] of Object.entries(aggregates)) {
      if (agg.comments.length) await kvs.set(feedbackStorageKey(id, round.id, accountId), agg.comments);
    }
    const members = report.members.map((m) => ({
      accountId: m.accountId,
      name: m.name,
      averages: aggregates[m.accountId]?.averages ?? null,
      overall: aggregates[m.accountId]?.overall ?? null,
      flag: flags[m.accountId],
    }));
    rounds[rounds.length - 1] = { ...round, status: 'closed', closedAt, results: { periodDays, members } };
    await kvs.set(roundsStorageKey(id), rounds);
  } catch (err) {
    // Re-open the round so the admin can simply try again; nothing was published.
    console.error('closePeerRound failed', err);
    rounds[rounds.length - 1] = round;
    await kvs.set(roundsStorageKey(id), rounds);
    return { error: `Could not close the round: ${err.message}` };
  }

  // Results are committed now; deleting raw ratings is clean-up only. A failed delete leaves a record that is never
  // read again (closed rounds use frozen results), so it is logged instead of undoing the close.
  try {
    const cleanup = await Promise.allSettled(
      (await loadSubmissions(id, round.id)).map((sub) => kvs.delete(`${reviewPrefix(id, round.id)}${sub.reviewerId}`)),
    );
    const failed = cleanup.filter((r) => r.status === 'rejected').length;
    if (failed) console.error(`closePeerRound: ${failed} raw submissions could not be deleted`);
  } catch (err) {
    console.error('closePeerRound: raw submission clean-up failed', err);
  }
  return { ok: true };
});

// Deletes all peer review data of the project (project admins only): closed rounds with their frozen averages, flags
// and comments, plus any raw ratings or feedback left behind by earlier clean-ups. Refused while a round is open or
// closing, so no submission or close can write into data being erased.
// shortcut: no lock against an admin opening a round (or the weekly privacy job rewriting names) during the few seconds
// of deletion; upgrade to a storage transaction if this ever matters.
resolver.define('deletePeerResults', async ({ context }) => {
  const { key, id } = context.extension.project;
  if (!(await canAdministerProject(key))) return { error: 'Only project admins can delete review results.' };
  const rounds = (await kvs.get(roundsStorageKey(id))) ?? [];
  if (rounds.some((r) => r.status !== 'closed')) return { error: 'Close the open review round first.' };
  if (!rounds.length) return { error: 'There are no closed review rounds to delete.' };
  try {
    // Feedback keys are known from the frozen results, and direct deletes do not depend on eventually consistent queries.
    await Promise.all(
      rounds.flatMap((r) =>
        (r.results?.members ?? []).filter((m) => m.accountId).map((m) => kvs.delete(feedbackStorageKey(id, r.id, m.accountId))),
      ),
    );
    // Then sweep everything else under this project's peer prefixes, including rounds that already left the list.
    await purgeByPrefix(`peer-feedback:${id}:`);
    await purgeByPrefix(`peer-review:${id}:`);
  } catch (err) {
    console.error('deletePeerResults failed', err);
    return { error: 'Some review data could not be deleted. The rounds are still listed; please try again.' };
  }
  await kvs.delete(roundsStorageKey(id));
  return { ok: true, deleted: rounds.length };
});

export const handler = resolver.getDefinitions();
