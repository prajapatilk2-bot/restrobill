import { ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { PermissionsService, type AuthorizedRequest } from './permissions.service';

/** The permission a route needs. On a class it counts for every route that does not name its own. */
export const Perm = (...keys: string[]): MethodDecorator & ClassDecorator => SetMetadata('perm', keys);

/** Logged in + allowed (role, own exceptions, limits, manager approval). */
@Injectable()
export class PermGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector, private readonly perms: PermissionsService) { super(); }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    await super.canActivate(ctx);
    const keys = this.reflector.getAllAndOverride<string[] | undefined>('perm', [ctx.getHandler(), ctx.getClass()]) ?? [];
    const req = ctx.switchToHttp().getRequest<AuthorizedRequest>();
    for (const k of keys) await this.perms.authorize(req, k);
    return true;
  }
}
