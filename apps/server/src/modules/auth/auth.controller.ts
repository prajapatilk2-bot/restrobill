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
import { JwtAuthGuard, RolesGuard, Roles, CurrentUser } from './guards';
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
  @IsString() @MinLength(4) @MaxLength(8) pin!: string;
}

class UpdatePinDto {
  @IsString() @MinLength(4) @MaxLength(8) newPin!: string;
}

@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto.userId, dto.pin, dto.setupKey);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: JwtPayload) {
    return this.auth.getUser(user.sub);
  }

  /** Self-service PIN change – any authenticated user can change their own PIN */
  @Patch('me/pin')
  @UseGuards(JwtAuthGuard)
  async changeMyPin(@CurrentUser() user: JwtPayload, @Body() dto: UpdatePinDto) {
    if (dto.newPin === '0000') throw new BadRequestException('Please choose a PIN other than 0000.');
    await this.auth.updatePin(user.sub, dto.newPin);
    return { ok: true };
  }

  @Get('users')
  listUsers() {
    // Public – used by login screen to show name list; returns only id/name/role/isActive
    return this.auth.listUsers();
  }

  @Get('users/admin')
  @UseGuards(RolesGuard)
  @Roles('admin')
  listUsersAdmin() {
    return this.auth.listUsers();
  }

  @Post('users')
  @UseGuards(RolesGuard)
  @Roles('admin')
  createUser(@Body() dto: CreateUserDto) {
    return this.auth.createUser(dto.name, dto.role, dto.pin);
  }

  @Patch('users/:id/pin')
  @UseGuards(RolesGuard)
  @Roles('admin')
  updatePin(@Param('id') id: string, @Body() dto: UpdatePinDto) {
    if (dto.newPin === '0000') throw new BadRequestException('Please choose a PIN other than 0000.');
    return this.auth.updatePin(id, dto.newPin);
  }

  @Delete('users/:id')
  @UseGuards(RolesGuard)
  @Roles('admin')
  deactivateUser(@Param('id') id: string) {
    this.auth.deactivateUser(id);
    return { ok: true };
  }
}
