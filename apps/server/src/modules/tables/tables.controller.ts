import { Perm, PermGuard } from '../access/perm.guard';
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  UseGuards,
} from '@nestjs/common';
import { TablesService } from './tables.service';
import { JwtAuthGuard, CurrentUser } from '../auth/guards';
import type { JwtPayload } from '../auth/auth.service';
import { AuditService } from '../access/audit.service';
import {
  IsString, IsNumber, Min, Max, MinLength, MaxLength, IsArray, ArrayMinSize, ArrayMaxSize, ValidateNested, IsOptional,
} from 'class-validator';
import { Type } from 'class-transformer';

class CreateTableDto {
  @IsString() name!: string;
  @IsNumber() @Min(1) @Max(50) capacity!: number;
  /** the part of the restaurant: "Garden", "AC hall" */
  @IsOptional() @IsString() @MaxLength(30) section?: string;
}

class BulkTableDto {
  @IsString() @MinLength(1) @MaxLength(40) name!: string;
  @IsNumber() @Min(1) @Max(50) capacity!: number;
}

class BulkCreateDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => BulkTableDto)
  tables!: BulkTableDto[];
}

@Controller('api/tables')
@UseGuards(JwtAuthGuard)
export class TablesController {
  constructor(
    private readonly tables: TablesService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list() {
    return this.tables.list();
  }

  @Get('sections')
  sections() {
    return this.tables.sections();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.tables.getById(id);
  }

  @Post()
  @UseGuards(PermGuard) @Perm('table.manage')
  create(@Body() dto: CreateTableDto, @CurrentUser() user: JwtPayload) {
    return this.audit.with(
      () => this.tables.create(dto.name, dto.capacity, dto.section),
      (t) => ({ user, action: 'table.add', entity: 'table', entityId: t.id, summary: `Added table ${t.name}${t.section ? ` in ${t.section}` : ''}`, after: { name: t.name, capacity: t.capacity, section: t.section } }),
    );
  }

  @Post('bulk')
  @UseGuards(PermGuard) @Perm('table.manage')
  bulkCreate(@Body() dto: BulkCreateDto) {
    return this.tables.bulkCreate(dto.tables);
  }

  @Patch(':id')
  @UseGuards(PermGuard) @Perm('table.manage')
  update(@Param('id') id: string, @Body() dto: CreateTableDto, @CurrentUser() user: JwtPayload) {
    const before = this.tables.getById(id);
    return this.audit.with(
      () => this.tables.update(id, dto.name, dto.capacity, dto.section),
      (t) => ({
        user, action: 'table.edit', entity: 'table', entityId: id, summary: before.name === t.name ? `Changed table ${t.name}` : `Renamed table ${before.name} to ${t.name}`,
        before: { name: before.name, capacity: before.capacity, section: before.section }, after: { name: t.name, capacity: t.capacity, section: t.section },
      }),
    );
  }

  /** Takes the table off the screens. The bills that were made on it keep its name. */
  @Delete(':id')
  @UseGuards(PermGuard) @Perm('table.manage')
  delete(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    const before = this.tables.getById(id);
    this.audit.with(
      () => this.tables.delete(id),
      () => ({ user, action: 'table.remove', entity: 'table', entityId: id, summary: `Removed table ${before.name}`, before: { name: before.name, capacity: before.capacity, section: before.section }, after: { removed: true } }),
    );
    return { ok: true };
  }
}
