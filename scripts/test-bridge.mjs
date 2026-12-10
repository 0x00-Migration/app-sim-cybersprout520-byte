import vm from 'node:vm';
import { bridgeScript } from '../src/bridge.js';

const calls = [];
const context = {
  console,
  crypto: globalThis.crypto,
  TextDecoder,
  TextEncoder,
  URL,
  Date,
  Math,
  JSON,
  Object,
  Array,
  String,
  Number,
  Boolean,
  setTimeout,
  clearTimeout,
  location: { pathname: '/', href: '' },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  window: {},
  fetch: async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (url === '/api/workspaces') return Response.json({ workspaces: [{ id: 'ws1' }] });
    if (url === '/api/workflows' && method === 'POST') return Response.json({ id: 'wf1', workspaceId: 'ws1' });
    if (url === '/api/workflows/wf1/state' && method === 'GET') return Response.json({ blocks: { start: { id: 'start', type: 'start_trigger', name: 'Start', position: { x: 0, y: 0 }, subBlocks: {}, outputs: {}, enabled: true } }, edges: [], loops: {}, parallels: {} });
    if (url === '/api/workflows/wf1/state' && method === 'PUT') return Response.json({ success: true });
    if (url === '/api/workflows/wf1/execute') {
      const frames = 'data: {"type":"block:completed","data":{"blockId":"a","blockName":"Agent","output":"hello","durationMs":2}}\n\ndata: {"type":"execution:completed","data":{"success":true,"duration":3}}\n\n';
      return new Response(frames, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === '/api/workflows') return Response.json({ data: [{ id: 'wf1', name: 'Demo', workspaceId: 'ws1', updatedAt: 'now' }] });
    return Response.json({ error: 'not found' }, { status: 404 });
  },
};
vm.createContext(context);
vm.runInContext(bridgeScript, context);
await new Promise((resolve) => setTimeout(resolve, 20));
const created = await context.window.__simDopame.createWorkflow({ name: 'Demo', withStarterBlocks: true });
const run = await context.window.__simDopame.runWorkflow('wf1');
const put = calls.find((call) => call.method === 'PUT');
console.log(JSON.stringify({ created, run, blocks: Object.keys(put.body.blocks), edges: put.body.edges.length }));
