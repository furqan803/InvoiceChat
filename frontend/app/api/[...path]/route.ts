import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function forward(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const { path } = await context.params;
  const target = new URL(process.env.API_INTERNAL_URL || 'http://127.0.0.1:8000');
  target.pathname = '/' + path.map(encodeURIComponent).join('/');
  target.search = req.nextUrl.search;

  const headers = new Headers();
  for (const name of [
    'origin',
    'cookie',
    'content-type',
    'content-length',
    'x-invoicechat',
    'x-deletion-receipt',
  ]) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }

  if (process.env.TRUST_INGRESS_IP === 'true') {
    const ip = req.headers.get('x-real-ip');
    if (ip) headers.set('x-invoicechat-client-ip', ip);
  }

  const limit =
    path.join('/') === 'documents' ? 20 * 1024 * 1024 + 65536 : 512 * 1024;
  if (Number(headers.get('content-length') ?? 0) > limit) {
    return Response.json(
      { detail: 'Request exceeds the size limit.' },
      { status: 413 }
    );
  }

  let exceeded = false;
  let seen = 0;
  const body = req.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > limit) {
          exceeded = true;
          controller.error(new Error('Request too large'));
        } else {
          controller.enqueue(chunk);
        }
      },
    })
  );

  try {
    const opts: RequestInit & { duplex?: 'half' } = {
      method: req.method,
      headers,
      redirect: 'manual',
      cache: 'no-store',
      signal: req.signal,
    };
    if (body) {
      opts.body = body;
      opts.duplex = 'half';
    }

    const response = await fetch(target, opts);
    const out = new Headers();
    for (const h of [
      'content-type',
      'content-disposition',
      'location',
      'cache-control',
      'x-accel-buffering',
      'referrer-policy',
    ]) {
      const value = response.headers.get(h);
      if (value) out.set(h, value);
    }
    for (const cookie of response.headers.getSetCookie()) {
      out.append('set-cookie', cookie);
    }

    return new Response(response.body, {
      status: response.status,
      headers: out,
    });
  } catch {
    return Response.json(
      {
        detail: exceeded
          ? 'Request exceeds the size limit.'
          : 'The workspace service is unavailable. Please try again.',
      },
      {
        status: exceeded ? 413 : 503,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }
}

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const PATCH = forward;
export const DELETE = forward;
