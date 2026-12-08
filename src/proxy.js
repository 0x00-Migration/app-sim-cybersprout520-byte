const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function stripSecureFromCookie(cookie) {
  return cookie.replace(/;\s*Secure(?=\s*;|\s*$)/gi, '');
}

export async function proxyRequest(request, runtime) {
  const incomingUrl = new URL(request.url);
  const isRealtime = incomingUrl.pathname === '/socket.io' || incomingUrl.pathname.startsWith('/socket.io/');
  const upstreamPort = isRealtime ? runtime.realtime : runtime.app;
  const targetUrl = `http://127.0.0.1:${upstreamPort}${incomingUrl.pathname}${incomingUrl.search}`;
  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  const forwardHeaders = new Headers();
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'host' || lower === 'accept-encoding') return;
    forwardHeaders.append(key, value);
  });
  forwardHeaders.set('accept-encoding', 'identity');
  forwardHeaders.set('host', incomingUrl.host || 'acde.local');
  forwardHeaders.set('x-forwarded-host', incomingUrl.host || 'acde.local');
  forwardHeaders.set('x-forwarded-proto', incomingUrl.protocol.replace(':', '') || 'http');
  forwardHeaders.set('x-forwarded-for', '127.0.0.1');

  let upstream;
  try {
    upstream = await fetch(targetUrl, {
      method,
      headers: forwardHeaders,
      body: hasBody ? request.body : undefined,
      duplex: 'half',
      redirect: 'manual',
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return Response.json({ error: 'Sim backend is unavailable', detail }, { status: 502 });
  }

  const headers = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      HOP_BY_HOP_HEADERS.has(lower) ||
      lower === 'set-cookie' ||
      lower === 'content-encoding' ||
      lower === 'content-length'
    ) return;
    if (lower === 'location') {
      const origins = [`http://127.0.0.1:${upstreamPort}`, 'http://acde.local'];
      const matched = origins.find((origin) => value.startsWith(origin));
      headers.set('location', matched ? `${incomingUrl.origin}${value.slice(matched.length)}` : value);
      return;
    }
    headers.append(key, value);
  });

  const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
  for (const cookie of cookies) {
    headers.append('set-cookie', incomingUrl.protocol === 'http:' ? stripSecureFromCookie(cookie) : cookie);
  }

  return new Response(method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}
