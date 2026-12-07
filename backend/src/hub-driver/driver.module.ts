import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HubCommandService } from '../hub/hub-command.service';
import { PrismaModule } from '../prisma/prisma.module';
import { HubDriverController } from './driver.controller';
import { HubDriverService } from './driver.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [HubDriverController],
  providers: [HubDriverService, HubCommandService],
})
export class HubDriverModule {}
