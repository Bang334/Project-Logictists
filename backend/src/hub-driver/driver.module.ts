import { AssignmentExpiry } from './assignment-expiry';
import { GpsAlertController } from './gps-alert.controller';
import { GpsAlerts } from '../trip-monitoring/gps-alerts';
import { TripIncidentInboxController, TripMonitoringController } from './trip-monitoring.controller';
import { TripMonitoringService } from './trip-monitoring.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HubCommandService } from '../hub/hub-command.service';
import { HubModule } from '../hub/hub.module';
import { PrismaModule } from '../prisma/prisma.module';
import { HubDriverController } from './driver.controller';
import { HubDriverService } from './driver.service';
import { PrivateDriverProofStorage } from './private-proof-storage';

@Module({
  imports: [AuthModule, PrismaModule, HubModule],
  controllers: [GpsAlertController, HubDriverController, TripMonitoringController, TripIncidentInboxController],
  providers: [AssignmentExpiry, GpsAlerts, TripMonitoringService, HubDriverService, HubCommandService, PrivateDriverProofStorage],
})
export class HubDriverModule {}
