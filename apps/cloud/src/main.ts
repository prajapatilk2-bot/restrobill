import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as path from 'path';
import { AppModule } from './app.module';
import { DbService } from './db/db.service';

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ['log', 'warn', 'error'] });
  app.set('trust proxy', 1); // Render puts a proxy in front; needed for real client IPs and https detection
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '4mb' });

  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'");
    next();
  });
  // Static files are read-only; this server never writes to disk.
  app.useStaticAssets(path.join(__dirname, 'public'), { maxAge: 0 });
  app.enableShutdownHooks();
  return app;
}

async function main(): Promise<void> {
  const app = await createApp();
  const db = app.get(DbService);
  await db.migrate();
  const port = parseInt(process.env.PORT ?? '10000', 10);
  await app.listen(port, '0.0.0.0');
  console.log(`RestroBill cloud listening on ${port}`);
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error('Cloud failed to start:', err.message);
    process.exit(1);
  });
}
