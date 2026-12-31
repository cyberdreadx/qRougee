/**
 * The iPhone and Android apps call these functions from inside the app, not from
 * the website, so browsers' cross-site rules need them named here. No cookies
 * are involved: every request that does anything carries a wallet signature.
 */
const APPS = new Set(['capacitor://localhost', 'https://localhost']);

export function withAppAccess(handler: (req: Request) => Promise<Response>) {
    return async (req: Request): Promise<Response> => {
        const origin = req.headers.get('origin') ?? '';
        const allowed = APPS.has(origin);
        const res = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await handler(req);
        res.headers.append('vary', 'origin');
        if (allowed) {
            res.headers.set('access-control-allow-origin', origin);
            res.headers.set('access-control-allow-methods', 'GET, POST');
            res.headers.set('access-control-allow-headers', 'content-type');
            res.headers.set('access-control-max-age', '86400');
        }
        return res;
    };
}
