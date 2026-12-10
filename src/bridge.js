export const bridgeScript = String.raw`
(() => {
  const dyn = (specifier) => new Function('s', 'return import(s)')(specifier);
  const key = 'sim.acde.next-window';
  let actions;
  let open;

  const fail = (code, message) => Object.assign(new Error(message), { code });
  const fit = (value) => JSON.stringify(value).length <= 48000 ? value : { truncated: true, value: String(value).slice(0, 12000) };

  async function api(path, init) {
    const response = await fetch(path, {
      ...(init || {}),
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...((init && init.headers) || {}) },
    });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!response.ok) {
      const message = body && (body.error || body.message) || response.status + ' ' + response.statusText;
      throw fail('sim_' + response.status, typeof message === 'string' ? message : JSON.stringify(message));
    }
    return body;
  }

  async function workspaceId(explicit) {
    if (explicit) return explicit;
    const data = await api('/api/workspaces');
    const list = data && (data.workspaces || data.data) || [];
    if (!list.length) throw fail('no_workspace', 'No workspace is available for this account.');
    return list[0].id;
  }

  function block(id, type, name, position, subBlocks, outputs, triggerMode) {
    return {
      id, type, name, position, subBlocks, outputs: outputs || {},
      enabled: true, horizontalHandles: true, advancedMode: false,
      triggerMode: !!triggerMode, height: 0, data: {}, locked: false,
    };
  }

  function sub(id, type, value) { return { id, type, value }; }

  async function createWorkflow(args) {
    const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'New Workflow';
    const home = await workspaceId(args.workspaceId);
    const created = await api('/api/workflows', { method: 'POST', body: JSON.stringify({ name, workspaceId: home }) });
    const workflowId = created.id;
    const url = '/workspace/' + home + '/w/' + workflowId;
    if (args.withStarterBlocks === false) return { workflowId, url, blocks: [] };

    const state = await api('/api/workflows/' + encodeURIComponent(workflowId) + '/state');
    const blocks = { ...(state.blocks || {}) };
    const start = Object.values(blocks).find((item) => item.type === 'start_trigger');
    if (!start) throw fail('no_start_block', 'The new workflow has no Start block.');
    start.position = { x: 0, y: 0 };

    const agentId = crypto.randomUUID();
    const functionId = crypto.randomUUID();
    blocks[agentId] = block(agentId, 'agent', 'Agent', { x: 420, y: 0 }, {
      messages: sub('messages', 'messages-input', [{ role: 'user', content: 'Say hello to the user in one short sentence.' }]),
      model: sub('model', 'combobox', 'vllm/local-mock'),
      apiKey: sub('apiKey', 'short-input', 'local'),
      temperature: sub('temperature', 'slider', 0.3),
      maxTokens: sub('maxTokens', 'short-input', '100'),
      tools: sub('tools', 'tool-input', []),
      memoryType: sub('memoryType', 'dropdown', 'none'),
    }, {
      content: { type: 'string' }, model: { type: 'string' },
      tokens: { type: 'object' }, toolCalls: { type: 'json' },
    });
    blocks[functionId] = block(functionId, 'function', 'Function', { x: 840, y: 0 }, {
      language: sub('language', 'dropdown', 'javascript'),
      code: sub('code', 'code', 'return { ok: true, message: "function block ran" }'),
    }, {
      result: { type: 'json' }, stdout: { type: 'string' }, files: { type: 'file[]' },
    });

    const edge = (source, target) => ({
      id: crypto.randomUUID(), source, target,
      sourceHandle: 'source', targetHandle: 'target', type: 'default', data: {},
    });
    await api('/api/workflows/' + encodeURIComponent(workflowId) + '/state', {
      method: 'PUT',
      body: JSON.stringify({
        blocks,
        edges: [...(state.edges || []), edge(start.id, agentId), edge(agentId, functionId)],
        loops: state.loops || {}, parallels: state.parallels || {}, lastSaved: Date.now(),
      }),
    });
    return { workflowId, url, blocks: [start.id, agentId, functionId] };
  }

  async function runWorkflow(workflowId, signal) {
    const response = await fetch('/api/workflows/' + encodeURIComponent(workflowId) + '/execute', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ triggerType: 'manual', stream: true, input: {} }),
      signal,
    });
    if (!response.ok || !response.body) {
      const text = await response.text();
      throw fail('execution_failed', text || 'Execution failed with ' + response.status);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let success = false;
    let duration = 0;
    let error = null;
    const steps = [];
    const handle = (type, payload) => {
      const data = payload && payload.data || payload;
      if (type === 'block:completed') steps.push({ blockId: data.blockId, blockName: data.blockName, success: true, output: data.output, durationMs: data.durationMs });
      if (type === 'block:error') steps.push({ blockId: data.blockId, blockName: data.blockName, success: false, output: data.error, durationMs: data.durationMs });
      if (type === 'execution:completed') { success = !!data.success; duration = Number(data.duration) || 0; }
      if (type === 'execution:error') { success = false; error = typeof data.error === 'string' ? data.error : JSON.stringify(data.error); }
    };
    const drain = (chunk, flush) => {
      buffer += chunk;
      const frames = buffer.split('\n\n');
      buffer = flush ? '' : frames.pop() || '';
      for (const frame of frames) {
        let type = '';
        let data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) type = line.slice(6).trim();
          if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (!data) continue;
        try { const payload = JSON.parse(data); handle(type || payload.type || 'message', payload); } catch {}
      }
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      drain(decoder.decode(value, { stream: true }), false);
    }
    drain(decoder.decode(), true);
    return fit({ success, duration, steps, error });
  }

  const handlers = {
    async list_workflows() {
      const data = await api('/api/workflows');
      const workflows = (data && (data.data || data.workflows) || []).map((item) => ({
        id: item.id, name: item.name, workspaceId: item.workspaceId || '', updatedAt: item.updatedAt || '',
      }));
      return { workflows };
    },
    async create_workflow(args) { return createWorkflow(args || {}); },
    async run_workflow(args, call) {
      if (!args || typeof args.workflowId !== 'string' || !args.workflowId) throw fail('bad_arguments', 'workflowId is required.');
      const result = await runWorkflow(args.workflowId, call && call.signal);
      if (result.error && !result.steps.length) throw fail('execution_failed', result.error);
      return result;
    },
    async open_workflow(args) {
      if (!args || typeof args.workflowId !== 'string' || !args.workflowId) throw fail('bad_arguments', 'workflowId is required.');
      const data = await api('/api/workflows/' + encodeURIComponent(args.workflowId));
      const item = data && data.data || data;
      const url = '/workspace/' + item.workspaceId + '/w/' + item.id;
      localStorage.setItem(key, JSON.stringify({ url, at: Date.now() }));
      await open('sim', null, { newWindow: true });
      return { opened: true, url };
    },
  };

  async function boot() {
    try {
      const self = (await dyn('acde:window')).window;
      open = (await dyn('acde:open')).open;
      self.setMenus([{
        id: 'file', label: 'File', items: [
          { id: 'new-window', label: 'New Window', shortcut: 'ctrl+n', onSelect: () => open('sim', null, { newWindow: true }).catch(() => {}) },
          { type: 'separator' },
          { id: 'close', label: 'Close Window', onSelect: () => self.close() },
        ],
      }]);
    } catch {}

    try { actions = (await dyn('acde:actions')).actions; } catch {}
    if (actions) {
      for (const [name, handler] of Object.entries(handlers)) {
        actions.handle(name, async (args, call) => {
          try { return { ok: true, output: fit(await handler(args || {}, call || {})) }; }
          catch (error) { return { error: { code: error.code || 'failed', message: String(error.message || error) } }; }
        });
      }
    }

    try {
      const next = JSON.parse(localStorage.getItem(key) || 'null');
      if (next && Date.now() - next.at < 20000) {
        localStorage.removeItem(key);
        if (next.url !== location.pathname) location.href = next.url;
      }
    } catch {}
    window.__simDopame = { createWorkflow, runWorkflow, handlers };
  }
  boot();
})();
`;
