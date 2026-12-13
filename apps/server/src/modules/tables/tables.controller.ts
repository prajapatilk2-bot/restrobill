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
import { JwtAuthGuard, RolesGuard, Roles } from '../auth/guards';
import { IsString, IsNumber, Min, Max } from 'class-validator';

class CreateTableDto {
  @IsString() name!: string;
  @IsNumber() @Min(1) @Max(50) capacity!: number;
}

class BulkCreateDto {
  tables!: { name: string; capacity: number }[];
}

@Controller('api/tables')
@UseGuards(JwtAuthGuard)
export class TablesController {
  constructor(private readonly tables: TablesService) {}

  @Get()
  list() {
    return this.tables.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.tables.getById(id);
  }

  @Post()
  @UseGuards(RolesGuard)
  @Roles('admin')
  create(@Body() dto: CreateTableDto) {
    return this.tables.create(dto.name, dto.capacity);
  }

  @Post('bulk')
  @UseGuards(RolesGuard)
  @Roles('admin')
  bulkCreate(@Body() dto: BulkCreateDto) {
    return this.tables.bulkCreate(dto.tables);
  }

  @Patch(':id')
  @UseGuards(RolesGuard)
  @Roles('admin')
  update(@Param('id') id: string, @Body() dto: CreateTableDto) {
    return this.tables.update(id, dto.name, dto.capacity);
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('admin')
  delete(@Param('id') id: string) {
    this.tables.delete(id);
    return { ok: true };
  }
}
