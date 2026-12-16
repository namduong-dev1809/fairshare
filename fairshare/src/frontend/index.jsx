import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  HorizontalBarChart,
  Inline,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  Toggle,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { setupSteps } from '../setup.js';

// Time windows a team typically reviews: one sprint (14 days), a week, or a month.
const DAY_OPTIONS = [
  { label: 'Last 7 days', value: 7 },
  { label: 'Last 14 days', value: 14 },
  { label: 'Last 30 days', value: 30 },
];

// Column headers for the member table; the keys must match the cell keys built in toRows().
// Wide tables and the chart scroll inside this box, so on a phone they do not stretch the page (and the chart and tabs with it).
// width 0 keeps the wide content from sizing the parent; minWidth 100% then fills the parent's real width.
const scrollX = xcss({ overflowX: 'auto', width: '0', minWidth: '100%' });

const TABLE_HEAD = {
  cells: [
    { key: 'member', content: 'Member' },
    { key: 'story', content: 'Story points' },
    { key: 'docs', content: 'Docs' },
    { key: 'points', content: 'Total' },
    { key: 'share', content: 'Share' },
    { key: 'issues', content: 'Completed issues' },
    { key: 'pages', content: 'Confluence pages' },
    { key: 'status', content: 'Status' },
  ],
};

/** Turns report members into DynamicTable rows. */
function toRows(members) {
  return members.map((m) => ({
    key: m.accountId,
    cells: [
      { key: 'member', content: m.name },
      { key: 'story', content: String(m.storyPoints) },
      { key: 'docs', content: String(m.docPoints) },
      { key: 'points', content: String(m.points) },
      { key: 'share', content: `${Math.round(m.share * 100)}%` },
      { key: 'issues', content: m.issues.length ? m.issues.join(', ') : '—' },
      { key: 'pages', content: m.pages.length ? m.pages.join(', ') : '—' },
      {
        key: 'status',
        content: m.atRisk ? <Lozenge appearance="removed">At risk</Lozenge> : <Lozenge appearance="success">On track</Lozenge>,
      },
    ],
  }));
}

// Rubric shown in the peer review form; keys must match CRITERIA in src/peer.js.
const CRITERIA = [
  { key: 'quality', label: 'Quality of work' },
  { key: 'reliability', label: 'Reliability & deadlines' },
  { key: 'communication', label: 'Communication' },
  { key: 'initiative', label: 'Initiative' },
];
const SCORE_OPTIONS = [1, 2, 3, 4, 5].map((n) => ({ label: String(n), value: n }));

const FLAG_TEXT = {
  'rated-high-low-activity': 'Rated highly, low activity',
  'rated-low-high-activity': 'Rated low, high activity',
};
// Missing scores must not read as agreement.
const flagText = (m) => (m.overall == null ? 'Not enough reviews' : m.flag ? FLAG_TEXT[m.flag] : 'Consistent');

/** Anonymous results of the last closed round, side by side with the contribution flags. */
const PeerResults = ({ peerReview }) => {
  const head = {
    cells: [
      { key: 'member', content: 'Member' },
      ...CRITERIA.map((c) => ({ key: c.key, content: c.label })),
      { key: 'overall', content: 'Overall' },
      { key: 'flag', content: 'Data vs. ratings' },
    ],
  };
  const rows = peerReview.members.map((m) => ({
    key: m.accountId,
    cells: [
      { key: 'member', content: m.name },
      ...CRITERIA.map((c) => ({ key: c.key, content: m.averages ? String(m.averages[c.key]) : '—' })),
      { key: 'overall', content: m.overall != null ? String(m.overall) : '—' },
      { key: 'flag', content: <Lozenge appearance={m.flag ? 'moved' : 'default'}>{flagText(m)}</Lozenge> },
    ],
  }));

  return (
    <Stack space="space.100">
      <Heading size="small">Peer review: {peerReview.round.name}</Heading>
      <Text>
        Anonymous averages (1–5), frozen when the round closed. A member's scores appear only when at least 3 teammates
        reviewed them. "Data vs. ratings" compares them with contribution during the round's own{' '}
        {peerReview.round.periodDays} {peerReview.round.periodDays === 1 ? 'day' : 'days'} and flags disagreement: worth a conversation, not a verdict.
      </Text>
      <Box xcss={scrollX}>
        <DynamicTable head={head} rows={rows} />
      </Box>
    </Stack>
  );
};

/** Form for rating every teammate in the open round, plus round controls for project admins. */
const PeerReview = ({ onRoundClosed }) => {
  const [state, setState] = useState(null);
  const [ratings, setRatings] = useState({});
  const [comments, setComments] = useState({});
  const [roundName, setRoundName] = useState('');
  const [message, setMessage] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = () =>
    invoke('getPeerState')
      .then((s) => {
        setState(s);
        setRatings(s.mySubmission?.ratings ?? {});
        setComments(s.mySubmission?.comments ?? {});
      })
      .catch((err) => setMessage({ appearance: 'error', text: err.message }));

  useEffect(() => {
    load();
  }, []);

  // Shows the backend's answer and refreshes the section; `after` runs only on success.
  const run = async (name, payload, successText, after) => {
    const result = await invoke(name, payload).catch((err) => ({ error: err.message }));
    setMessage(result.error ? { appearance: 'error', text: result.error } : { appearance: 'success', text: successText });
    if (!result.error) {
      after?.();
      load();
    }
  };

  const setScore = (targetId, criterion, value) =>
    setRatings((prev) => ({ ...prev, [targetId]: { ...prev[targetId], [criterion]: value } }));

  if (!state) {
    return message ? (
      <SectionMessage appearance="error" title="Peer review could not be loaded">
        <Text>{message.text}</Text>
        <Button onClick={load}>Retry</Button>
      </SectionMessage>
    ) : (
      <Spinner label="Loading peer review" />
    );
  }
  const open = state.round?.status === 'open';

  return (
    <Stack space="space.200">
      <Heading size="small">Peer review{state.round ? `: ${state.round.name} (${state.round.status})` : ''}</Heading>

      {open && state.isMember && (
        <Stack space="space.200">
          <Text>Rate each teammate from 1 (poor) to 5 (excellent). Teammates never see who gave which rating: results show averages only once 3 people reviewed someone. You can change your answers until the round closes. Comments go to the person they are about, so write them as you would say them.</Text>
          {state.teammates.map((t) => (
            <Stack key={t.accountId} space="space.100">
              <Text>
                <Strong>{t.name}</Strong>
              </Text>
              <Inline space="space.100" shouldWrap>
                {CRITERIA.map((c) => (
                  <Stack key={c.key} space="space.050">
                    <Text>{c.label}</Text>
                    <Select
                      options={SCORE_OPTIONS}
                      value={SCORE_OPTIONS.find((o) => o.value === ratings[t.accountId]?.[c.key]) ?? null}
                      onChange={(o) => setScore(t.accountId, c.key, o.value)}
                    />
                  </Stack>
                ))}
              </Inline>
              <TextArea
                placeholder="Optional comment (anonymous, max 500 characters)"
                value={comments[t.accountId] ?? ''}
                onChange={(e) => setComments((prev) => ({ ...prev, [t.accountId]: e.target.value }))}
              />
            </Stack>
          ))}
          <Button
            appearance="primary"
            onClick={() =>
              run('submitPeerReview', { roundId: state.round.id, submission: { ratings, comments } }, 'Your review was saved.')
            }
          >
            {state.mySubmission ? 'Update my review' : 'Submit my review'}
          </Button>
        </Stack>
      )}
      {open && !state.isMember && <Text>Only project members can review in this round.</Text>}
      {!open && <Text>No review round is open right now.</Text>}
      {state.feedbackForMe?.comments.length > 0 && (
        <SectionMessage appearance="information" title={`Anonymous feedback for you (${state.feedbackForMe.roundName})`}>
          {state.feedbackForMe.comments.map((c) => (
            <Text key={c}>“{c}”</Text>
          ))}
        </SectionMessage>
      )}

      {state.canManage &&
        (open ? (
          <Button onClick={() => run('closePeerRound', {}, 'Round closed. Results now appear in the report.', onRoundClosed)}>
            Close round and publish averages
          </Button>
        ) : (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Textfield placeholder='Round name, e.g. "Sprint 1"' value={roundName} onChange={(e) => setRoundName(e.target.value)} />
            <Button appearance="primary" onClick={() => run('openPeerRound', { name: roundName }, 'Round opened.', () => setRoundName(''))}>
              Open review round
            </Button>
          </Inline>
        ))}

      {state.canDeleteResults &&
        (confirmDelete ? (
          <SectionMessage appearance="warning" title="Delete all review results?">
            <Text>
              This permanently deletes every closed round's averages, discrepancy flags and comments from FairShare.
              Reports already published to Confluence keep their content and page history.
            </Text>
            <Inline space="space.100" shouldWrap>
              <Button
                appearance="danger"
                onClick={() => run('deletePeerResults', {}, 'Closed review rounds were deleted.', () => { setConfirmDelete(false); onRoundClosed(); })}
              >
                Delete permanently
              </Button>
              <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            </Inline>
          </SectionMessage>
        ) : (
          <Button appearance="subtle" onClick={() => setConfirmDelete(true)}>
            Delete closed review results
          </Button>
        ))}

      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

const PAGE_WEIGHT_OPTIONS = [0, 0.25, 0.5, 1].map((n) => ({ label: `${n} point per page`, value: n }));
const AT_RISK_OPTIONS = [0.25, 0.5, 0.75].map((n) => ({ label: `below ${n * 100}% of an equal share`, value: n }));

/** Opt-in early warning: at-risk members are @-mentioned in the weekly report, so Confluence notifies them. */
const NotifySettings = ({ enabled, onChange }) => {
  const [message, setMessage] = useState(null);
  const toggle = async () => {
    const result = await invoke('setNotifyAtRisk', { enabled: !enabled }).catch((err) => ({ error: err.message }));
    if (result.error) setMessage(result.error);
    else {
      setMessage(null);
      onChange(result.enabled);
    }
  };
  return (
    <Stack space="space.100">
      <Heading size="small">Early warning</Heading>
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Toggle id="notify-at-risk" label="@-mention at-risk members in the weekly report" isChecked={enabled} onChange={toggle} />
        <Text>
          @-mention at-risk members in the weekly Confluence report. Confluence may notify them (e-mail, mobile),
          depending on their access and notification settings; a member who stays at risk may not be notified again.
          Their name becomes a profile link visible to everyone who can read the report.
        </Text>
      </Inline>
      {message && (
        <SectionMessage appearance="error">
          <Text>{message}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

/** Lets project admins tune how much documentation counts and when someone is flagged. */
const WeightSettings = ({ weights, onSaved }) => {
  const [pageWeight, setPageWeight] = useState(weights.pageWeight);
  const [atRiskRatio, setAtRiskRatio] = useState(weights.atRiskRatio);
  const [message, setMessage] = useState(null);

  const save = async () => {
    const result = await invoke('setWeights', { pageWeight, atRiskRatio }).catch((err) => ({ error: err.message }));
    setMessage(result.error ? { appearance: 'error', text: result.error } : { appearance: 'success', text: 'Scoring weights saved.' });
    if (!result.error) onSaved();
  };

  return (
    <Stack space="space.100">
      <Heading size="small">Scoring</Heading>
      <Text>Confluence page value</Text>
      <Select options={PAGE_WEIGHT_OPTIONS} value={PAGE_WEIGHT_OPTIONS.find((o) => o.value === pageWeight)} onChange={(o) => setPageWeight(o.value)} />
      <Text>Flag a member as at risk when their share is</Text>
      <Select options={AT_RISK_OPTIONS} value={AT_RISK_OPTIONS.find((o) => o.value === atRiskRatio)} onChange={(o) => setAtRiskRatio(o.value)} />
      <Button appearance="primary" onClick={save}>
        Save scoring
      </Button>
      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

/** Lets project admins link the team's Confluence space; the link is stored per Jira project. */
const SpaceSettings = ({ currentKey, onSaved }) => {
  const [value, setValue] = useState(currentKey ?? '');
  const [message, setMessage] = useState(null);
  const [publishing, setPublishing] = useState(false);

  // Posts this week's report to the linked space now, instead of waiting for the weekly job.
  const publish = async () => {
    setPublishing(true);
    const result = await invoke('publishNow').catch((err) => ({ error: err.message }));
    setPublishing(false);
    setMessage(
      result.error
        ? { appearance: 'error', text: result.error }
        : { appearance: 'success', text: `Published "${result.title}" to Confluence.` },
    );
  };

  const save = async () => {
    const result = await invoke('setSpaceKey', { spaceKey: value }).catch((err) => ({ error: err.message }));
    if (result.error) {
      setMessage({ appearance: 'error', text: result.error });
    } else {
      setMessage({ appearance: 'success', text: result.spaceKey ? `Linked to space ${result.spaceKey}.` : 'Confluence space unlinked.' });
      onSaved();
    }
  };

  return (
    <Stack space="space.100">
      <Heading size="small">Confluence space</Heading>
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Textfield placeholder="Space key, e.g. FS" value={value} onChange={(e) => setValue(e.target.value)} />
        <Button appearance="primary" onClick={save}>
          Save
        </Button>
        <Button onClick={publish} isDisabled={!currentKey || publishing}>
          {publishing ? 'Publishing…' : 'Publish report now'}
        </Button>
      </Inline>
      <Text>A report for the last 7 days is also published to this space automatically every week.</Text>
      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

/** Proposes a fairer split of open issues; each move only happens when someone clicks its Assign button. */
const RebalanceSection = ({ days }) => {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);

  const suggest = async () => {
    setLoading(true);
    setResult(await invoke('getRebalance', { days }).catch((err) => ({ error: err.message })));
    setLoading(false);
  };

  const assign = async (s) => {
    const res = await invoke('assignIssue', { issueKey: s.issueKey, accountId: s.to }).catch((err) => ({ error: err.message }));
    setMessage(res.error ? { appearance: 'error', text: res.error } : { appearance: 'success', text: `${res.issueKey} assigned to ${res.assignee}.` });
    if (!res.error) suggest();
  };

  return (
    <Stack space="space.100">
      <Heading size="small">Fairer split of open work</Heading>
      <Text>Suggests who could take which open issue so that loads even out. Nothing changes until you click Assign.</Text>
      <LoadingButton isLoading={loading} onClick={suggest}>
        Suggest a fairer split
      </LoadingButton>
      {result?.error && (
        <SectionMessage appearance="error">
          <Text>{result.error}</Text>
        </SectionMessage>
      )}
      {result && !result.error && result.suggestions.length === 0 && <Text>No suggested moves: either the open work is already evenly spread, or no single issue would narrow the gap.</Text>}
      {result?.suggestions?.map((s) => (
        <Inline key={s.issueKey} space="space.100" alignBlock="center" shouldWrap>
          <Stack space="space.050">
            <Text>
              <Strong>{s.issueKey}</Strong> {s.summary} ({s.points} pt): {s.fromName ?? 'unassigned'} → <Strong>{s.toName}</Strong>
            </Text>
            <Text>{s.reason}</Text>
          </Stack>
          <Button onClick={() => assign(s)}>Assign</Button>
        </Inline>
      ))}
      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

/** Shown until FairShare has what it needs; each open step says how to fix it, so an empty page never looks broken. */
const GettingStarted = ({ report }) => {
  const { steps, complete } = setupSteps(report);
  if (complete) return null;
  return (
    <SectionMessage appearance="information" title="Getting started with FairShare">
      <Stack space="space.100">
        {steps.map((step) => (
          <Stack key={step.key} space="space.050">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={step.done ? 'success' : step.optional ? 'default' : 'inprogress'}>
                {step.done ? 'Done' : step.optional ? 'Optional' : 'To do'}
              </Lozenge>
              <Text>{step.label}</Text>
            </Inline>
            {!step.done && <Text>{step.hint}</Text>}
          </Stack>
        ))}
        <Text>
          Also try: if your site has Rovo, ask the FairShare agent "Who is falling behind in {report.projectKey}?". Open
          "FairShare – All teams" from the Jira Apps menu to see every team at once.
        </Text>
      </Stack>
    </SectionMessage>
  );
};

/** The main view: team summary, warnings, chart, member table and work that is credited to nobody. */
const ContributionPanel = ({ report }) => {
  const atRisk = report.members.filter((m) => m.atRisk);
  return (
    <Stack space="space.200">
      <GettingStarted report={report} />
      {report.warnings.map((w) => (
        <SectionMessage key={w} appearance="warning">
          <Text>{w}</Text>
        </SectionMessage>
      ))}

      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge>{`${report.members.length} members`}</Lozenge>
        <Lozenge appearance="inprogress">{`${report.totalPoints} points in ${report.days} days`}</Lozenge>
        <Lozenge appearance={atRisk.length ? 'removed' : 'success'}>
          {atRisk.length ? `${atRisk.length} at risk` : 'Nobody at risk'}
        </Lozenge>
      </Inline>

      {report.totalPoints === 0 ? (
        <EmptyState
          header={`No contribution points in the last ${report.days} days`}
          description="Move issues to Done (with story points) or edit pages in the linked Confluence space, then come back. Try a longer window above."
        />
      ) : (
        <Box xcss={scrollX}>
          <HorizontalBarChart data={report.members} xAccessor="name" yAccessor="points" title="Total points by member" />
        </Box>
      )}

      <Box xcss={scrollX}>
        <DynamicTable head={TABLE_HEAD} rows={toRows(report.members)} emptyView="No project members found." />
      </Box>

      <Text>
        Total = story points of issues moved to Done + {report.weights.pageWeight} per Confluence page created or edited,
        in the last {report.days} days. Members below {Math.round(report.weights.atRiskRatio * 100)}% of an equal share are
        marked at risk. Issues without an estimate count as 1 point. Work outside Jira and Confluence is not visible here: use this to start a conversation, not to
        grade.
      </Text>

      {report.unassignedIssues.length > 0 && (
        <Text>Completed but unassigned (credited to no one): {report.unassignedIssues.join(', ')}</Text>
      )}
      {report.nonMemberIssues.length > 0 && (
        <Text>Completed by apps, bots or deactivated accounts (not in shares): {report.nonMemberIssues.join(', ')}</Text>
      )}
      {report.nonMemberPages.length > 0 && (
        <Text>Pages also edited by people outside the project (their edits are not counted): {report.nonMemberPages.join(', ')}</Text>
      )}
    </Stack>
  );
};

const App = () => {
  const [days, setDays] = useState(14);
  const [report, setReport] = useState(null);
  const [canConfigure, setCanConfigure] = useState(false);
  const [notifyAtRisk, setNotifyAtRisk] = useState(false);
  // Bumped after the Confluence link changes, to reload the report with the new space.
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    invoke('getSettings')
      .then((settings) => {
        setCanConfigure(settings.canConfigure);
        setNotifyAtRisk(settings.notifyAtRisk);
      })
      .catch(() => setCanConfigure(false));
  }, []);

  // Re-fetch whenever the time window changes. The backend resolver reads the project from Forge's context.
  useEffect(() => {
    // If the user switches the window before this request finishes, its late answer must not replace the newer one.
    let stale = false;
    setReport(null);
    invoke('getReport', { days })
      .then((result) => !stale && setReport(result))
      .catch((err) => !stale && setReport({ error: err.message }));
    return () => {
      stale = true;
    };
  }, [days, reloadToken]);

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center" shouldWrap>
        <Heading size="medium">FairShare</Heading>
        <Select
          options={DAY_OPTIONS}
          value={DAY_OPTIONS.find((o) => o.value === days)}
          onChange={(option) => setDays(option.value)}
        />
      </Inline>

      {!report && <Spinner label="Loading contributions" />}

      {report?.error && (
        <SectionMessage appearance="error" title="Could not build the report">
          <Text>{report.error}</Text>
        </SectionMessage>
      )}

      {report && !report.error && (
        <Tabs id="fairshare-tabs">
          <TabList>
            <Tab>Contribution</Tab>
            <Tab>Peer review</Tab>
            {canConfigure && <Tab>Settings</Tab>}
          </TabList>
          <TabPanel>
            <Stack space="space.400">
              <ContributionPanel report={report} />
              <RebalanceSection days={days} />
            </Stack>
          </TabPanel>
          <TabPanel>
            <Stack space="space.300">
              {report.peerReview ? (
                <PeerResults peerReview={report.peerReview} />
              ) : (
                <Text>Results appear here once a project admin closes a review round.</Text>
              )}
              <PeerReview onRoundClosed={() => setReloadToken((t) => t + 1)} />
            </Stack>
          </TabPanel>
          {canConfigure && (
            <TabPanel>
              <Stack space="space.400">
                <SpaceSettings currentKey={report.spaceKey} onSaved={() => setReloadToken((t) => t + 1)} />
                <WeightSettings weights={report.weights} onSaved={() => setReloadToken((t) => t + 1)} />
                <NotifySettings enabled={notifyAtRisk} onChange={setNotifyAtRisk} />
              </Stack>
            </TabPanel>
          )}
        </Tabs>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
