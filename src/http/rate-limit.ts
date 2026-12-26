import type { NextFunction, Request, Response } from 'express';

/** Fixed window per client IP, in memory: enough for a single instance. */
export function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, number>();
  setInterval(() => hits.clear(), windowMs).unref();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? 'unknown';
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    if (n > max) return void res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many requests, slow down' });
    next();
  };
}
