import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { TransportSettingsController } from './transport-settings.controller';
import { DriverPayPolicyController } from './driver-pay-policy.controller';
import { DriverPayrollService } from './driver-payroll.service';
import { DriverPayrollMobileController } from './driver-payroll-mobile.controller';
import { HubCommandService } from '../hub/hub-command.service';

@Module({
  controllers: [SettingsController, TransportSettingsController, DriverPayPolicyController, DriverPayrollMobileController],
  providers: [SettingsService, DriverPayrollService, HubCommandService],
  exports: [SettingsService],
})
export class SettingsModule {}
