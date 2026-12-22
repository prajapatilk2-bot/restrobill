import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessController, ApprovalsController, StaffController } from './access.controller';
import { AuditService } from './audit.service';
import { PermGuard } from './perm.guard';
import { PermissionsService } from './permissions.service';
import { StaffService } from './staff.service';

/** Permissions, approvals, staff and the audit log. Global: every module checks permissions through it. */
@Global()
@Module({
  imports: [AuthModule],
  providers: [AuditService, PermissionsService, StaffService, PermGuard],
  controllers: [StaffController, AccessController, ApprovalsController],
  exports: [AuditService, PermissionsService, StaffService, PermGuard],
})
export class AccessModule {}
