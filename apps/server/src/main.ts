import './bootstrap-env';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { isCloud } from './cloud/role';
import { WsAdapter } from '@nestjs/platform-ws';
import { ValidationPipe, Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { AuthService } from './modules/auth/auth.service';
import * as os from 'os';
import * as path from 'path';
// Resolve express from platform-express so we don't need an extra dependency
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
const expressLib: { static: (root: string) => any } = require(
  require.resolve('express', { paths: [require.resolve('@nestjs/platform-express')] }),
);
import * as QRCode from 'qrcode';

const webDistPath = path.join(__dirname, '..', '..', 'web', 'dist');

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['log', 'warn', 'error'], bodyParser: false });
  // the shop PC hands back what it did in an emergency in batches of up to 500 records
  app.useBodyParser('json', { limit: '4mb' });
  if (isCloud()) {
    // Render puts a proxy in front: needed for real client addresses and to know the page came by https
    app.set('trust proxy', 1);
    app.disable('x-powered-by');
    app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      next();
    });
  }

  // Global validation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: false,
      transform: true,
    }),
  );

  // WebSocket adapter (plain ws, works over plain HTTP – no secure-context requirement)
  app.useWebSocketAdapter(new WsAdapter(app));

  // Serve web sub-apps – explicit SPA routes BEFORE static catch-all
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const httpApp = app.getHttpAdapter().getInstance() as any;
  const posHtml = path.join(webDistPath, 'pos.html');
  const waiterHtml = path.join(webDistPath, 'waiter.html');
  const kitchenHtml = path.join(webDistPath, 'kitchen.html');
  const printHtml = path.join(webDistPath, 'print.html');
  const indexHtml = path.join(webDistPath, 'index.html');
  httpApp.get(['/pos', '/pos/*'], (_req: any, res: any) => res.sendFile(posHtml));
  httpApp.get(['/waiter', '/waiter/*'], (_req: any, res: any) => res.sendFile(waiterHtml));
  httpApp.get(['/kitchen', '/kitchen/*'], (_req: any, res: any) => res.sendFile(kitchenHtml));
  httpApp.get(['/print', '/print/*'], (_req: any, res: any) => res.sendFile(printHtml));
  httpApp.use(expressLib.static(webDistPath));
  httpApp.get('*', (req: any, res: any, next: any) => {
    if ((req.path as string).startsWith('/api/') || (req.path as string).startsWith('/ws')) {
      next();
      return;
    }
    res.sendFile(indexHtml);
  });

  // CORS for local LAN (waiter phones on same network)
  app.enableCors({ origin: '*', credentials: false });

  const port = parseInt(process.env.PORT ?? '3000', 10);
  await app.listen(port, '0.0.0.0');

  // Ensure at least one admin exists
  const auth = app.get(AuthService);
  auth.ensureDefaultAdmin();

  // Print LAN IP and QR code for waiter URL
  const lanIp = getLanIp();
  const waiterUrl = `http://${lanIp}:${port}/waiter`;

  const logger = new Logger('Bootstrap');
  logger.log(`Server listening on http://0.0.0.0:${port}`);
  logger.log(`Admin panel : http://${lanIp}:${port}/admin`);
  logger.log(`POS panel   : http://${lanIp}:${port}/pos`);
  logger.log(`Waiter URL  : ${waiterUrl}`);

  // Print waiter QR to terminal (staff can also see it in the admin panel)
  try {
    const qr = await QRCode.toString(waiterUrl, { type: 'terminal', small: true });
    console.log('\n=== Waiter App QR (scan on phone) ===');
    console.log(qr);
    console.log(`URL: ${waiterUrl}\n`);
  } catch {
    // QR in terminal is optional
  }
}

function getLanIp(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

bootstrap().catch((err: Error) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
