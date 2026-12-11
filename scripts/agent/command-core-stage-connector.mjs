export function openCommandCoreStageConnector({ endpoint, application, workerKey, siteServiceToken, fetcher = fetch }) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.pathname !== '/worker/mcp' || url.search || url.hash || url.username || url.password ||
      !application || !workerKey || !siteServiceToken) throw Error('Invalid staged worker connection');
  const headers = {
    'content-type': 'application/json',
    authorization: 'Bearer ' + workerKey,
    'OAI-Sites-Authorization': 'Bearer ' + siteServiceToken,
  };
  let sequence = 0;
  async function rpc(method, params, signal) {
    const id = ++sequence;
    const timeout = AbortSignal.timeout(15_000);
    const response = await fetcher(url, {
      method: 'POST', redirect: 'error', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw Object.assign(Error('Staged Command Core connection rejected'), { status: response.status });
    let reply;
    try {reply=await response.json();} catch(error) {
      if(!(error instanceof SyntaxError))throw error;
      throw Object.assign(Error('Invalid staged Command Core reply JSON'),{code:'ecc_invalid_rpc_envelope'});
    }
    if(reply?.jsonrpc!=='2.0'||reply.id!==id)
      throw Object.assign(Error('Invalid staged Command Core reply envelope'),{code:'ecc_invalid_rpc_envelope'});
    if(reply.error)throw Object.assign(Error('Staged Command Core RPC was rejected'),{code:'ecc_rpc_denied'});
    if(!reply.result)throw Object.assign(Error('Staged Command Core result was missing'),{code:'ecc_invalid_rpc_envelope'});
    return reply.result;
  }
  return {
    close() {},
    async ready(signal) {
      const discovery = await rpc('server/discover', {}, signal);
      const versions=discovery.supportedVersions;
      if(!Array.isArray(versions)||versions.length===0||versions.length>32||
         versions.some(v=>typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))) {
        throw Object.assign(Error('Invalid staged worker version advertisement'),{code:'ecc_invalid_rpc_envelope'});
      }
      if(!versions.includes('2026-07-28')) {
        throw Object.assign(Error('Staged worker protocol is unavailable'),{code:'ecc_protocol_unsupported'});
      }
    },
    async call(args, tool, { signal } = {}) {
      const { worker_key: _workerKey, ...parameters } = args;
      const name = tool.split('.').at(-1);
      const result = await rpc('tools/call', { name, arguments: { ...parameters, application_id: application } }, signal);
      const value = result.structuredContent ?? JSON.parse(result.content.find(item => item.type === 'text').text);
      if (result.isError || value.error || (value.status !== undefined && (value.status < 200 || value.status >= 300))) {
        const error = Object.assign(Error('Staged Command Core operation rejected'), { status: value.status });
        if (value.error === 'Task graph changed. Reload or replay the same operation ID.') error.code = 'task_version_conflict';
        if (value.error === 'Attempt lease is stale or invalid') error.code = 'lease_rejected';
        throw error;
      }
      return value;
    },
  };
}
