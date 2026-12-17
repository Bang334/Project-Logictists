import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { TransportSettingsController } from './transport-settings.controller';
import { DriverPayPolicyController } from './driver-pay-policy.controller';

@Module({
  controllers: [SettingsController, TransportSettingsController, DriverPayPolicyController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
