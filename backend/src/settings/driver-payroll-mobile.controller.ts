import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import { AuthRequest, RequirePermission } from '../auth/access';
import { DriverPayrollMonthDto } from './dto/driver-payroll.dto';
import { DriverPayrollService } from './driver-payroll.service';

@Controller('hub/driver/payroll')
@RequirePermission('driver.profile.read')
export class DriverPayrollMobileController {
  constructor(private readonly payroll: DriverPayrollService) {}

  @Get('summary')
  @Header('Cache-Control', 'private, no-store')
  summary(@Req() req: AuthRequest, @Query() query: DriverPayrollMonthDto) {
    return this.payroll.ownSummary(req.user, query.month);
  }
}
