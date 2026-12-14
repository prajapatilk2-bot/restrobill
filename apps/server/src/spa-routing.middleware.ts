import { Injectable, NestMiddleware } from '@nestjs/common';
import * as path from 'path';
import * as fs from 'fs';

const webDistPath = path.join(__dirname, '..', '..', 'web', 'dist');

const SPA_ROUTES: Array<{ prefix: string; html: string }> = [
  { prefix: '/pos', html: 'pos.html' },
  { prefix: '/waiter', html: 'waiter.html' },
];

@Injectable()
export class SpaRoutingMiddleware implements NestMiddleware {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  use(req: any, res: any, next: any): void {
    if (req.method !== 'GET' || (req.path as string).startsWith('/api/') || (req.path as string).startsWith('/ws')) {
      next();
      return;
    }

    for (const { prefix, html } of SPA_ROUTES) {
      const p = req.path as string;
      if (p === prefix || p.startsWith(`${prefix}/`)) {
        const htmlPath = path.join(webDistPath, html);
        if (fs.existsSync(htmlPath)) {
          res.sendFile(htmlPath);
        } else {
          next();
        }
        return;
      }
    }

    next();
  }
}
