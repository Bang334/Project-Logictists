import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { StaffAccountsService } from './staff-accounts.service';

@Module({ controllers: [UsersController], providers: [UsersService, StaffAccountsService] })
export class UsersModule {}
