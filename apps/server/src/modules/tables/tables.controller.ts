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
import { JwtAuthGuard } from '../auth/guards';
import {
  IsString, IsNumber, Min, Max, MinLength, MaxLength, IsArray, ArrayMinSize, ArrayMaxSize, ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class CreateTableDto {
  @IsString() name!: string;
  @IsNumber() @Min(1) @Max(50) capacity!: number;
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
  @UseGuards(PermGuard) @Perm('table.manage')
  create(@Body() dto: CreateTableDto) {
    return this.tables.create(dto.name, dto.capacity);
  }

  @Post('bulk')
  @UseGuards(PermGuard) @Perm('table.manage')
  bulkCreate(@Body() dto: BulkCreateDto) {
    return this.tables.bulkCreate(dto.tables);
  }

  @Patch(':id')
  @UseGuards(PermGuard) @Perm('table.manage')
  update(@Param('id') id: string, @Body() dto: CreateTableDto) {
    return this.tables.update(id, dto.name, dto.capacity);
  }

  @Delete(':id')
  @UseGuards(PermGuard) @Perm('table.manage')
  delete(@Param('id') id: string) {
    this.tables.delete(id);
    return { ok: true };
  }
}
