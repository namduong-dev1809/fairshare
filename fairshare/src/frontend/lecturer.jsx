import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Textfield,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Same windows as the project page.
const DAY_OPTIONS = [
  { label: 'Last 7 days', value: 7 },
  { label: 'Last 14 days', value: 14 },
  { label: 'Last 30 days', value: 30 },
];

// Wide table scrolls inside this box instead of stretching the page on small screens.
// width 0 keeps the wide content from sizing the parent; minWidth 100% then fills the parent's real width.
const scrollX = xcss({ overflowX: 'auto', width: '0', minWidth: '100%' });

// How many team summaries are computed at the same time; each one is a full report on the backend.
const CONCURRENCY = 4;

const HEAD = {
  cells: [
    { key: 'project', content: 'Team project' },
    { key: 'members', content: 'Members' },
    { key: 'points', content: 'Points' },
    { key: 'risk', content: 'At risk' },
    { key: 'peer', content: 'Peer review flags' },
    { key: 'notes', content: 'Data notes' },
  ],
};

/** One table row per project; rows fill in as their summaries arrive. */
function toRow(project, summary) {
  const cells = [{ key: 'project', content: <Link href={`/browse/${project.key}`}>{`${project.name} (${project.key})`}</Link> }];
  const blank = ['points', 'risk', 'peer', 'notes'].map((key) => ({ key, content: '' }));
  if (!summary) return { key: project.id, cells: [...cells, { key: 'members', content: <Spinner size="small" label="Loading" /> }, ...blank] };
  if (summary.error) return { key: project.id, cells: [...cells, { key: 'members', content: summary.error }, ...blank] };
  return {
    key: project.id,
    cells: [
      ...cells,
      { key: 'members', content: String(summary.members) },
      { key: 'points', content: String(summary.totalPoints) },
      {
        key: 'risk',
        content: summary.atRisk.length ? <Lozenge appearance="removed">{summary.atRisk.join(', ')}</Lozenge> : <Lozenge appearance="success">None</Lozenge>,
      },
      { key: 'peer', content: summary.discrepancies ? <Lozenge appearance="moved">{`${summary.discrepancies} flagged`}</Lozenge> : '—' },
      // Warnings mean the numbers may be incomplete (no linked space, unreadable Confluence, truncated roster…).
      { key: 'notes', content: summary.warnings.length ? summary.warnings.join(' ') : '—' },
    ],
  };
}

const App = () => {
  const [query, setQuery] = useState('');
  const [days, setDays] = useState(14);
  const [projects, setProjects] = useState(null);
  const [summaries, setSummaries] = useState({});
  const [error, setError] = useState(null);
  const [run, setRun] = useState(0);

  // Lists projects, then computes their summaries a few at a time. A newer search cancels an older one.
  useEffect(() => {
    let cancelled = false;
    setProjects(null);
    setSummaries({});
    setError(null);
    (async () => {
      const list = await invoke('listProjects', { query }).catch((err) => ({ error: err.message }));
      if (cancelled) return;
      if (list.error) return setError(list.error);
      setProjects(list);
      const queue = [...list.projects];
      const worker = async () => {
        while (queue.length && !cancelled) {
          const project = queue.shift();
          const summary = await invoke('getTeamSummary', { projectKey: project.key, days }).catch((err) => ({ error: err.message }));
          if (!cancelled) setSummaries((prev) => ({ ...prev, [project.id]: summary }));
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    })();
    return () => {
      cancelled = true;
    };
  }, [run, days]);

  const atRiskTeams = projects ? Object.values(summaries).filter((s) => s?.atRisk?.length).length : 0;

  return (
    <Stack space="space.200">
      <Heading size="large">FairShare – All teams</Heading>
      <Text>
        Every team project you can browse, with this period's contribution at a glance. Numbers use your own Jira and
        Confluence permissions. Open a project's FairShare tab for details.
      </Text>
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Textfield placeholder="Filter by project name or key" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Button appearance="primary" onClick={() => setRun((r) => r + 1)}>
          Search
        </Button>
        <Label labelFor="period">Period</Label>
        <Select id="period" inputId="period" options={DAY_OPTIONS} value={DAY_OPTIONS.find((o) => o.value === days)} onChange={(o) => setDays(o.value)} />
      </Inline>
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {!projects && !error && <Spinner label="Loading projects" />}
      {projects && (
        <Stack space="space.100">
          <Inline space="space.100">
            <Lozenge>{`${projects.projects.length} projects`}</Lozenge>
            <Lozenge appearance={atRiskTeams ? 'removed' : 'success'}>{`${atRiskTeams} with someone at risk`}</Lozenge>
          </Inline>
          {projects.more && <Text>Showing the first 50 projects. Use the filter to narrow them down.</Text>}
          <Box xcss={scrollX}>
            <DynamicTable head={HEAD} rows={projects.projects.map((p) => toRow(p, summaries[p.id]))} emptyView="No projects match." />
          </Box>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
