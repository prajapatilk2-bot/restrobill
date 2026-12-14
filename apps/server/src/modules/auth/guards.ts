import {
  Injectable,
  ExecutionContext,
  ForbiddenException,
  createParamDecorator,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserRole } from '@restrobill/shared';
import type { JwtPayload } from './auth.service';

// Decorator to restrict route to specific roles
export const Roles = (...roles: UserRole[]) => SetMetadata('roles', roles);

// Always require a valid JWT
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {}

// Require JWT + specific role(s)
@Injectable()
export class RolesGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  handleRequest<T extends JwtPayload>(
    err: Error,
    user: T,
    _info: unknown,
    context: ExecutionContext,
  ): T {
    if (err || !user) throw err ?? new ForbiddenException('Not authenticated');

    const required = this.reflector.get<UserRole[]>('roles', context.getHandler());
    if (required && required.length && !required.includes(user.role)) {
      throw new ForbiddenException(`Role '${user.role}' is not allowed here`);
    }
    return user;
  }
}

// Inject the current user from the JWT
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload => {
    const req = ctx.switchToHttp().getRequest<{ user: JwtPayload }>();
    return req.user;
  },
);
