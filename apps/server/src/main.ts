import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { ValidationPipe, Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { AuthService } from './modules/auth/auth.service';
import * as os from 'os';
import * as QRCode from 'qrcode';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: ['log', 'warn', 'error'] });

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
