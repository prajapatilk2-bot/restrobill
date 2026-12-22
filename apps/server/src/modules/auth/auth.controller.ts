import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  HttpCode,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtAuthGuard, CurrentUser } from './guards';
import { PermissionsService } from '../access/permissions.service';
import { StaffService } from '../access/staff.service';
import { Perm, PermGuard } from '../access/perm.guard';
import { LEGACY_ROLE, type User } from '@restrobill/shared';
import type { JwtPayload } from './auth.service';
import type { UserRole } from '@restrobill/shared';
import { IsString, MinLength, MaxLength, IsIn, IsOptional } from 'class-validator';

class LoginDto {
  @IsString() userId!: string;
  @IsString() @MinLength(4) @MaxLength(8) pin!: string;
  /** Only on the cloud, only for the very first login with the default PIN (see AuthService.login). */
  @IsOptional() @IsString() @MaxLength(200) setupKey?: string;
}

class CreateUserDto {
  @IsString() @MinLength(2) name!: string;
  @IsIn(['admin', 'cashier', 'waiter']) role!: UserRole;
  @IsString() @MinLength(1) @MaxLength(12) pin!: string;
}

class UpdatePinDto {
  @IsString() @MinLength(1) @MaxLength(12) newPin!: string;
}

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly perms: PermissionsService,
    private readonly staff: StaffService,
  ) {}

  /** Who is logged in and what they may do, so the screens can show only what is allowed (the server checks again). */
  private withAccess(user: User | null): User | null {
    if (!user) return null;
    const a = this.perms.accessOf(user.id);
    return a ? { ...user, roleId: a.roleId, roleName: a.roleName, isWaiter: a.isWaiter, permissions: a.grants } : user;
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto) {
    const r = await this.auth.login(dto.userId, dto.pin, dto.setupKey);
    const length = this.perms.security().pinLength;
    // a PIN from before the restaurant asked for longer ones: it still works today, but must be replaced now
    const newPinLength = !r.requirePinChange && dto.pin.length !== length ? length : undefined;
    return { ...r, user: this.withAccess(r.user), newPinLength };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: JwtPayload) {
    return this.withAccess(this.auth.getUser(user.sub));
  }

  /** Self-service PIN change – any authenticated user can change their own PIN */
  @Patch('me/pin')
  @UseGuards(JwtAuthGuard)
  async changeMyPin(@CurrentUser() user: JwtPayload, @Body() dto: UpdatePinDto) {
    await this.staff.setPin(user, user.sub, dto.newPin);
    return { ok: true };
  }

  @Get('users')
  listUsers() {
    // Public – used by login screen to show name list; returns only id/name/role/isActive
    return this.auth.listUsers();
  }

  @Get('users/admin')
  @UseGuards(PermGuard) @Perm('staff.manage')
  listUsersAdmin() {
    return this.auth.listUsers();
  }

  /** Older screens and tools: same rules as Admin, Staff (the old role picks the matching standard role). */
  @Post('users')
  @UseGuards(PermGuard) @Perm('staff.manage')
  async createUser(@CurrentUser() actor: JwtPayload, @Body() dto: CreateUserDto) {
    const s = await this.staff.create(actor, { name: dto.name, roleId: LEGACY_ROLE[dto.role], pin: dto.pin });
    return this.auth.getUser(s.id);
  }

  @Patch('users/:id/pin')
  @UseGuards(PermGuard) @Perm('staff.manage')
  async updatePin(@CurrentUser() actor: JwtPayload, @Param('id') id: string, @Body() dto: UpdatePinDto) {
    await this.staff.setPin(actor, id, dto.newPin);
  }

  @Delete('users/:id')
  @UseGuards(PermGuard) @Perm('staff.manage')
  deactivateUser(@CurrentUser() actor: JwtPayload, @Param('id') id: string) {
    this.staff.setActive(actor, id, false);
    return { ok: true };
  }
}
