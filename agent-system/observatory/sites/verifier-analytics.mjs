const day = 86_400_000;
const rows = result => result.results;
const numberOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const rate = (passed, sample) => sample ? passed / sample : null;

export async function verifierAnalytics(query, filter, values, range, now) {
  const source = `, population AS (SELECT *,
    CASE WHEN started_at IS NOT NULL AND completed_at>=started_at THEN completed_at-started_at
      WHEN started_at IS NULL AND json_type(report,'$.telemetry.duration_ms')='integer' AND json_extract(report,'$.telemetry.duration_ms')>=0
      THEN json_extract(report,'$.telemetry.duration_ms') END AS duration,
    CASE WHEN requested_at IS NOT NULL AND assigned_at>=requested_at THEN assigned_at-requested_at END AS queue_duration,
    CASE WHEN state='passed' AND completed_at>=json_extract(snapshot,'$.candidate_ready_at')
      THEN completed_at-json_extract(snapshot,'$.candidate_ready_at') END AS readiness_duration
    FROM (SELECT * FROM runs WHERE COALESCE(json_extract(snapshot,'$.purpose'),'full')='full') ${filter})`;
  const read = sql => query(source+' '+sql,...values);
  const summary=await read(`SELECT COUNT(*) AS total,
    COUNT(CASE WHEN display_state='active' THEN 1 END) AS running,
    COUNT(CASE WHEN display_state='queued' THEN 1 END) AS queued,
    COUNT(CASE WHEN state NOT IN ('queued','active') OR display_state IN ('interrupted','cancelled') THEN 1 END) AS completed,
    COUNT(CASE WHEN state='passed' THEN 1 END) AS passed,
    COUNT(CASE WHEN state IN ('repair-required','rejected') THEN 1 END) AS failed,
    COUNT(CASE WHEN display_state='externally-blocked' THEN 1 END) AS blocked,
    COUNT(CASE WHEN display_state='interrupted' THEN 1 END) AS interrupted,
    AVG(duration) AS average_duration_ms,COUNT(duration) AS duration_sample,SUM(duration) AS total_execution_ms,
    AVG(queue_duration) AS average_queue_ms,COUNT(queue_duration) AS queue_sample,
    AVG(readiness_duration) AS average_candidate_to_pass_ms,COUNT(readiness_duration) AS candidate_to_pass_sample,
    COUNT(DISTINCT CASE WHEN state='repair-required' THEN task_id END) AS repair_tasks,
    MIN(observed_at) AS first_observed,
    COUNT(CASE WHEN json_type(report,'$.nonblocking_findings')='array' THEN 1 END) AS advisory_sample,
    SUM(json_array_length(report,'$.nonblocking_findings')) AS advisory_count,
    COUNT(CASE WHEN json_type(report,'$.telemetry.usage.input_tokens')='integer' THEN 1 END) AS input_token_sample,
    SUM(json_extract(report,'$.telemetry.usage.input_tokens')) AS input_tokens,
    COUNT(CASE WHEN json_type(report,'$.telemetry.usage.output_tokens')='integer' THEN 1 END) AS output_token_sample,
    SUM(json_extract(report,'$.telemetry.usage.output_tokens')) AS output_tokens
    FROM population`).first();
  const span=Math.min(range.to,now)-Math.max(range.from,summary.first_observed??now);
  const bucket=span>365*day?'%Y':span>65*day?'%Y-%m':span<=day?'%Y-%m-%dT%H:00:00Z':'%Y-%m-%d';
  const bucketLabel=`strftime('${bucket}',observed_at/1000,'unixepoch')`;
  const [percentiles,findings,activity,projects,subprojects,workers,lineages,repair]=await Promise.all([
    read(`, ranked AS (SELECT duration,ROW_NUMBER() OVER (ORDER BY duration) AS n, COUNT(*) OVER () AS total
      FROM population WHERE duration IS NOT NULL)
      SELECT AVG(CASE WHEN n IN ((total+1)/2,(total+2)/2) THEN duration END) AS median_duration_ms,
      MAX(CASE WHEN n=(95*total+99)/100 THEN duration END) AS p95_duration_ms FROM ranked`).first(),
    read(`, reported_findings AS (
      SELECT CASE WHEN json_extract(c.value,'$.status')='failed' THEN 'blocking' ELSE 'blocked' END AS disposition,
        COALESCE(json_extract(c.value,'$.severity'),'Unreported') AS severity,
        COALESCE(json_extract(c.value,'$.category'),CASE WHEN json_extract(c.value,'$.status')='failed'
          THEN 'Objective failed' ELSE 'Verification blocked' END) AS category
      FROM population,json_each(population.report,'$.criteria') c
      WHERE json_extract(c.value,'$.status') IN ('failed','blocked')
      UNION ALL
      SELECT 'advisory',COALESCE(json_extract(a.value,'$.severity'),'Unreported'),
        COALESCE(json_extract(a.value,'$.category'),'Advisory finding')
      FROM population,json_each(population.report,'$.nonblocking_findings') a WHERE a.type='object'
    ) SELECT disposition,severity,category,COUNT(*) AS count FROM reported_findings GROUP BY disposition,severity,category`).all().then(rows),
    read(`SELECT ${bucketLabel} AS date,COUNT(*) AS total,
      COUNT(CASE WHEN state='passed' THEN 1 END) AS passed,
      COUNT(CASE WHEN state IN ('repair-required','rejected') THEN 1 END) AS failed,
      COUNT(CASE WHEN display_state IN ('externally-blocked','interrupted') THEN 1 END) AS blocked,
      COUNT(CASE WHEN state IN ('queued','active','cancelled') AND display_state NOT IN ('externally-blocked','interrupted') THEN 1 END) AS other,
      AVG(duration) AS average_duration_ms,COUNT(duration) AS duration_sample,
      AVG(queue_duration) AS average_queue_ms,COUNT(queue_duration) AS queue_sample
      FROM population GROUP BY date ORDER BY date`).all().then(rows),
    read(`SELECT COALESCE(project_name,'Unassigned') AS label, COUNT(*) AS count
      FROM population GROUP BY root_project_id,project_name ORDER BY count DESC,label LIMIT 20`).all().then(rows),
    read(`SELECT subproject_name AS label, COUNT(*) AS count
      FROM population WHERE subproject_id IS NOT NULL GROUP BY subproject_id,subproject_name ORDER BY count DESC,label LIMIT 20`).all().then(rows),
    read(`SELECT worker_id AS label,COUNT(*) AS count
      FROM population WHERE worker_id IS NOT NULL GROUP BY worker_id ORDER BY count DESC,label LIMIT 20`).all().then(rows),
    read(`, ancestry AS (
        SELECT id,task_id,id AS root_id,attempt_id AS root_attempt_id,
          json_extract(snapshot,'$.previous_review_id') AS parent_id,0 AS hop
        FROM runs WHERE diagnostic_request_id IS NULL
        UNION ALL
        SELECT a.id,a.task_id,p.id,p.attempt_id,json_extract(p.snapshot,'$.previous_review_id'),a.hop+1
        FROM ancestry a JOIN runs p ON p.id=a.parent_id AND p.task_id=a.task_id
        WHERE a.hop<3 AND p.diagnostic_request_id IS NULL
      ), lineage_roots AS (
        SELECT id,root_attempt_id,ROW_NUMBER() OVER (PARTITION BY id ORDER BY hop DESC) AS n FROM ancestry
      ), eligible AS (
        SELECT r.task_id,r.state,r.id,r.observed_at,root.root_attempt_id AS lineage_id
        FROM runs r JOIN lineage_roots root ON root.id=r.id AND root.n=1
        WHERE r.state IN ('passed','repair-required','rejected') AND COALESCE(json_extract(r.snapshot,'$.purpose'),'full')='full'
      ),
      firsts AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY task_id,lineage_id ORDER BY observed_at,id) AS n FROM eligible),
      cohort AS (SELECT DISTINCT f.task_id,f.lineage_id FROM firsts f JOIN population p ON p.id=f.id WHERE f.n=1),
      totals AS (SELECT f.task_id,f.lineage_id,COUNT(*) AS attempts,MAX(f.n=1 AND f.state='passed') AS first_pass,
        MAX(f.state='passed') AS eventual_pass FROM firsts f JOIN cohort c ON c.task_id=f.task_id AND c.lineage_id=f.lineage_id
        GROUP BY f.task_id,f.lineage_id)
      SELECT COUNT(*) AS sample,SUM(first_pass) AS first_passes,SUM(eventual_pass) AS eventual_passes,AVG(attempts) AS average_attempts
      FROM totals`).first(),
    read(`, requested_repairs AS (SELECT DISTINCT r.id,r.task_id FROM population r
        JOIN proposals p ON p.owner_id=r.owner_id AND p.namespace=r.namespace AND p.task_id=r.task_id
        JOIN json_each(p.engine,'$.verifier_repairs') receipt ON json_extract(receipt.value,'$.review_id')=r.id
        WHERE r.state='repair-required'),
      repair_outcomes AS (SELECT r.id,MAX(CASE WHEN v.state='passed' THEN 1 ELSE 0 END) AS confirmed
        FROM requested_repairs r LEFT JOIN runs v ON v.task_id=r.task_id
          AND COALESCE(json_extract(v.snapshot,'$.purpose'),'full')='full' AND EXISTS (
          SELECT 1 WHERE json_extract(v.snapshot,'$.previous_review_id')=r.id AND v.trigger='reverification' AND v.diagnostic_request_id IS NULL
        ) GROUP BY r.id)
      SELECT COUNT(*) AS sample,SUM(confirmed) AS confirmed FROM repair_outcomes`).first(),
  ]);
  const {first_observed,advisory_count,...counts}=summary;
  const sample=counts.passed+counts.failed;
  const failed=findings.filter(row=>row.disposition==='blocking').reduce((sum,row)=>sum+row.count,0);
  const confirmed=repair.confirmed??0;
  const metrics={...counts,...percentiles,pass_sample:sample,pass_rate:rate(counts.passed,sample),
    first_pass_sample:lineages.sample,first_pass_rate:rate(lineages.first_passes,lineages.sample),
    eventual_pass_sample:lineages.sample,eventual_pass_rate:rate(lineages.eventual_passes,lineages.sample),
    average_attempts:numberOrNull(lineages.average_attempts),blocking_findings:failed,nonblocking_findings:counts.advisory_sample ? advisory_count : null,
    repair_sample:repair.sample,repair_success_rate:rate(confirmed,repair.sample)};
  const grouped = key => [...findings.reduce((map,row)=>map.set(row[key],(map.get(row[key])??0)+row.count),new Map())]
    .map(([label,count])=>({label:label.replaceAll('-',' '),count})).sort((left,right)=>right.count-left.count||left.label.localeCompare(right.label));
  const severity=grouped('severity');
  const categories=grouped('category');
  return {metrics,charts:{activity,projects,subprojects,workers,severity,categories,
    repair:repair.sample?[{label:'Independently confirmed',count:confirmed},{label:'Confirmation pending or unavailable',count:repair.sample-confirmed}]:[]},
    definitions:{
      population:'Full semantic reviews only; excludes custody checks and pre-publication completion checks. Uses request time or last recorded activity for historical runs.',
      pass_rate:'Passed divided by passed, repair-required and rejected outcomes. The original outcome is retained after supersession.',
      duration:'Measured worker execution interval or historical Codex execution duration. Median averages the middle samples and P95 uses nearest rank.',
      lineage:'Cohort by first decided run in the selected scope. Explicit repair receipts link subsequent candidate decisions to the original run.',
      repair:'Repairs dispatched during the selected cohort that later received a linked independent pass.',
    }};
}