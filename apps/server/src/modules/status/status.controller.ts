import { Controller, Get } from '@nestjs/common';
import { StatusService } from './status.service';

@Controller('api/status')
export class StatusController {
  constructor(private readonly status: StatusService) {}

  @Get()
  get() {
    return this.status.getStatus();
  }
}
