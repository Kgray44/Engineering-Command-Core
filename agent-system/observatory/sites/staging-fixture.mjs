import { createServer } from 'node:http';
import { createCommandCore } from './command-core.mjs';

const owner = 'synthetic-staging-owner';
const workerKey = 'w'.repeat(64);
const proof = 'synthetic-transport-auth';
const fixtureRevision = 'a'.repeat(40);
const appId = 'aetherwake';
const repository = 'synthetic/observatory';
export async function startStage(part, { assets = {}, revision = fixtureRevision, applicationId = appId,
  applicationRepository = repository, applicationName = 'Synthetic staging application', fetcher, githubToken, publishToken,
  trustedWorkerOwnsCI, cloudEnabled, selectorsEnabled, verifierKey, intelligenceProvider, intelligenceRegistrars } = {}) {
  let core;
  let origin;
  const background=new Set();
  const context={waitUntil(promise){
    background.add(promise);
    void promise.then(()=>background.delete(promise),()=>background.delete(promise));
  }};
  const env = { FIRST: { DB: part.DB, OBSERVATORY_TASK_ENGINE_OWNER_ID: owner, OBSERVATORY_TASK_WORKER_KEY: workerKey, OBSERVATORY_VERIFIER_WORKER_KEY:verifierKey, GITHUB_READ_TOKEN: githubToken,
    GITHUB_INTEGRATION_PUBLISH_TOKEN:publishToken, OBSERVATORY_INTEGRATION_PUBLISH_OWNER_ID:publishToken?owner:undefined,
    OBSERVATORY_CODEX_CLOUD:cloudEnabled?'enabled':undefined, OBSERVATORY_CODEX_SELECTORS:selectorsEnabled?'enabled':undefined } };
  const server = createServer(async (incoming, outgoing) => {
    try {
      const method = incoming.method;
      const request = new Request(origin + incoming.url, {
        headers: incoming.headers, method, ...(method === 'POST' ? { body: incoming, duplex: 'half' } : {}),
      });
      const response = await core.fetch(request, env, context);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  core = createCommandCore({
    legacyApplication: applicationId,
    applications: [{ id: applicationId, name: applicationName, repository: applicationRepository, origin, binding: 'FIRST' }],
    trustedIdentity: request => request.headers.get('authorization') === 'Bearer ' + proof ? owner : null,
    ...(verifierKey ? { trustedWorkerIngress:request=>request.headers.get('x-fixture-ingress')===proof } :
      trustedWorkerOwnsCI ? { trustedWorkerIngress:()=>false } : {}),
    validate: () => true, validateEvent: () => true, assets, sourceRevision: revision,
    intelligenceProvider, intelligenceRegistrars,
    fetcher: fetcher ?? (async url => String(url).endsWith('/git/ref/heads/main')
      ? Response.json({ ref: 'refs/heads/main', object: { sha: revision } }) : new Response('', { status: 404 })),
  });
  async function workerTool(name,request,key) {
    const response = await fetch(origin+'/worker/mcp', {method:'POST',headers:{
      'content-type':'application/json',authorization:'Bearer '+key,'x-fixture-ingress':proof,
    },body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{
      name,arguments:{application_id:applicationId,request},
    }})});
    const result = await response.json();
    return result.result?.structuredContent ?? {status:response.status,error:result.error};
  }
  return {
    origin, proof,
    waitForBackground:()=>Promise.allSettled([...background]),
    verifier: (request,key=verifierKey) => workerTool('verifier_v1',request,key),
    taskWorker: request => workerTool('task_engine_v1',request,workerKey),
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
    run: async (path, body, authenticated = true) => {
      const response = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: {
        origin, 'content-type': 'application/json', 'oai-authenticated-user-id': 'spoofed',
        ...(authenticated ? { authorization: 'Bearer ' + proof } : {}),
      }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    },
  };
}
