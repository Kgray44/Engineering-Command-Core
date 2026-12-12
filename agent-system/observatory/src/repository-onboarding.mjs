import { applicationId, repositoryName } from '../sites/application-config.mjs';

const repoURL = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/?$/i;
const validSite = value => {
  try {
    const site=new URL(value);
    return site.protocol==='https:' && site.origin===value;
  } catch { return false; }
};
const sameRepo = (left,right) => typeof left==='string' && repositoryName.test(left) &&
  left.toLowerCase()===right.toLowerCase();

function normalizeRepository(value) {
  if (typeof value !== 'string' || value.length > 260) return null;
  const trimmed = value.trim();
  const match = repoURL.exec(trimmed);
  const repository = match ? match[1]+'/'+match[2].replace(/\.git$/i,'') : trimmed;
  return repositoryName.test(repository) && !repository.endsWith('/.') && !repository.endsWith('/..') ? repository : null;
}

async function read(path, fetcher, signal) {
  try {
    const response=await fetcher(path,{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal});
    if(!response.ok) return {status:response.status};
    return {status:response.status, body:await response.json()};
  } catch(error) {
    if(signal?.aborted) throw error;
    return {status:null};
  }
}

const configured = flag => flag===true ? 'configured' : flag===false ? 'unconfigured' : 'unverified';

// Use from an already authenticated ECC Site. This checks existing registration;
// it never provisions a Site, opens an arbitrary URL, or receives service keys.
export async function checkRepositoryOnboarding({ repository, origin, fetcher = fetch, signal } = {}) {
  const qualified = normalizeRepository(repository);
  if (!qualified) throw Object.assign(Error('Enter a GitHub repository as owner/name or its GitHub URL.'),{code:'invalid_repository'});
  if (!validSite(origin)) throw Object.assign(Error('Open an authenticated ECC Site first.'),{code:'invalid_origin'});
  const registry = await read('/api/applications',fetcher,signal);
  const initial = state => ({state,repository:qualified});
  if([401,403].includes(registry.status)) return initial('sign_in_required');
  if(!Array.isArray(registry.body?.applications)) return initial('registry_unavailable');
  const matches=registry.body.applications.filter(app=>sameRepo(app?.repository,qualified));
  if(!matches.length) return initial('not_registered');
  if(matches.length!==1) return initial('ambiguous_registration');
  const match=matches[0];
  if(typeof match.id!=='string'||!applicationId.test(match.id)) return initial('registration_unverified');
  const scope={repository:match.repository,application_id:match.id};

  const status=await read('/api/status',fetcher,signal);
  if([401,403].includes(status.status)) return {state:'sign_in_required',...scope};
  if(status.body?.status!=='ready') return {state:'setup_pending',...scope};
  const app=status.body.application;
  if(typeof app?.id!=='string'||!applicationId.test(app.id)||
      !registry.body.applications.some(registered=>registered?.id===app.id&&sameRepo(registered.repository,app.repository??''))) {
    return {state:'registration_unverified',...scope};
  }
  if(app.id!==match.id) return {state:'open_application',...scope};
  if(!sameRepo(app.repository,match.repository)) return {state:'registration_unverified',...scope};
  const [verifier,integrations]=await Promise.all([
    read('/api/verifier/v1',fetcher,signal),read('/api/integrations/v1',fetcher,signal),
  ]);
  const access = integrations.body?.access;
  return {state:'connected',...scope,capabilities:{
    independent_review:configured(verifier.body?.access?.enabled),
    pull_request_publication:configured(access?.publish_enabled),
    ci_controls:configured(access?.ci_enabled),
    protected_integration:configured(access?.merge_enabled),
  }};
}
