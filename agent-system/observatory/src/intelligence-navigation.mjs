import { taskSectionHref } from './task-workspace.mjs';

const ask = (label, question) => ({label, question});
const focus = (label, target, question) => ({label, target, question});
const link = (label, href) => ({label, href});

const briefing = [
  focus('Engineering briefing', 'engineering-briefing', 'What needs attention in the current engineering briefing?'),
  focus('Overnight recap', 'intelligence-overnight-recap', 'What completed overnight?'),
];
const memory = link('Engineering Memory', '#memory');
const changelog = link('Draft changelog', '#changelog');
const commands = {
  overview: briefing,
  activity: briefing,
  tasks: [ask('Find related Tasks', 'Which Tasks appear related?'), ask('Find blocked work', 'What is blocking active Tasks?')],
  detail: [
    focus('Execution intelligence', 'task-execution-intelligence', 'What is the current execution state of this Task?'),
    focus('Completion recap', 'task-delivery', 'What has been verified and merged for this Task?'),
  ],
  create: [focus('Draft with Intelligence', 'intelligence-task-draft')],
  verifier: [ask('Recurring verification failures', 'Which verification failures keep recurring?'), memory],
  'verifier-run': [{...focus('Verification insights', 'intelligence-verifier-run'), activate:'intelligence-verifier-overview'}, memory],
  merge: [ask('Explain merge blockers', 'Which delivery records are blocked and why?'), changelog],
  analytics: [ask('Ask about CI time', 'What is consuming the most CI time?'), link('Engineering briefing', '#engineering-briefing')],
  pulls: [changelog, ask('Ask what changed', 'What changed in the latest pull requests?')],
  runs: [ask('Ask about CI failures', 'Which CI runs failed recently?'), ask('Ask about CI time', 'What is consuming the most CI time?')],
  commit: [focus('Summarize this commit', 'intelligence-commit-summary'), changelog],
  changelog: [focus('Select a merged range', 'intelligence-changelog-range')],
  intelligence: [focus('Review usage', 'intelligence-usage'), memory],
};

export function intelligenceActions({
  page,demo=false,projectId,githubKind,githubId,lessonId,taskId,settingsSection,settingsHref='#intelligence',
}) {
  if (demo) return [];
  if (page==='projects') return projectId ? [
    focus('Explain project state', 'intelligence-project-explain', 'What is blocking this project?'),
    focus('Suggest next actions', 'intelligence-project-next', 'What should I investigate next in this project?'),
  ] : [ask('Ask about Projects', 'Which projects are blocked and why?'),memory];
  if (page==='github-detail') return githubKind==='pulls' ? [
    focus('Summarize this PR','intelligence-pr-summary','What changed in PR #'+githubId+'?'),changelog,
  ] : [
    focus('Investigate this run','ci-execution-intelligence','What happened in CI run '+githubId+'?'),
    ask('Ask about CI time','What is consuming the most CI time?'),
  ];
  if (page==='memory') return lessonId ? [
    {...focus('Inspect this lesson','intelligence-memory-review'), fallbackTarget:'intelligence-memory-detail'},link('All lessons','#memory'),
  ] : [
    focus('Search lessons','intelligence-memory-search'),
    focus('Propose a lesson','intelligence-memory-propose'),
  ];
  if (page==='detail'&&taskId) return commands.detail.map((action,index) =>
    ({...action, route:taskSectionHref(taskId,index===0?'execution':'delivery')}));
  if (page==='settings') return settingsSection==='intelligence' ? commands.intelligence : [link('Intelligence settings',settingsHref)];
  return Object.hasOwn(commands,page)?commands[page]:[];
}
