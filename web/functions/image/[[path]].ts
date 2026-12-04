// The servers' disk images, from R2 (the binding IMAGES), at the app's own address: /image/<name>. The page reads an
// image as its guest reads it, a range at a time (HEAD for its size, then GET with Range), so the image needs no
// address of its own and no CORS.

interface R2Range {
  offset?: number;
  length?: number;
  suffix?: number;
}
interface R2Object {
  size: number;
  httpEtag: string;
  body?: ReadableStream;
}
interface R2Bucket {
  head(key: string): Promise<R2Object | null>;
  get(key: string, options?: { range?: R2Range }): Promise<R2Object | null>;
}
interface Context {
  request: Request;
  env: { IMAGES: R2Bucket };
  params: { path?: string | string[] };
}

const headers = (o: R2Object, extra: Record<string, string> = {}) => ({
  "accept-ranges": "bytes",
  etag: o.httpEtag,
  // (a name is never used again for other bytes: a new image is a new name)
  "cache-control": "public, max-age=31536000, immutable",
  "content-type": "application/octet-stream",
  "cross-origin-resource-policy": "same-origin",
  ...extra,
});

export async function onRequest({ request, env, params }: Context): Promise<Response> {
  const key = ([] as string[]).concat(params.path ?? []).join("/");
  if (!/^[a-z0-9][a-z0-9._-]*\.qcow2$/.test(key)) return new Response("not here", { status: 404 });
  if (request.method === "HEAD") {
    const o = await env.IMAGES.head(key);
    if (!o) return new Response(null, { status: 404 });
    return new Response(null, { headers: headers(o, { "content-length": String(o.size) }) });
  }
  if (request.method !== "GET") return new Response("GET or HEAD", { status: 405 });
  const asked = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (!asked) {
    const o = await env.IMAGES.get(key);
    if (!o) return new Response("not here", { status: 404 });
    return new Response(o.body, { headers: headers(o, { "content-length": String(o.size) }) });
  }
  const start = Number(asked[1]);
  const head = await env.IMAGES.head(key);
  if (!head) return new Response("not here", { status: 404 });
  if (start >= head.size) {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${head.size}` } });
  }
  const end = Math.min(asked[2] === "" ? head.size - 1 : Number(asked[2]), head.size - 1);
  const o = await env.IMAGES.get(key, { range: { offset: start, length: end - start + 1 } });
  if (!o) return new Response("not here", { status: 404 });
  return new Response(o.body, {
    status: 206,
    headers: headers(o, {
      "content-length": String(end - start + 1),
      "content-range": `bytes ${start}-${end}/${head.size}`,
    }),
  });
}
