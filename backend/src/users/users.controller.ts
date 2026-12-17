import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { assertCompanyPermission, AuthRequest, RequirePermission } from '../auth/access';
import { AccountVersionDto, CreateUserDto, EmployeeProfileQueryDto, ListUsersDto, ProvisionMobileAccountDto, UpdateUserDto } from './users.dto';
import { UsersService } from './users.service';
import { StaffAccountsService } from './staff-accounts.service';
import { StaffAccountDto, StaffIdentity, StaffProfileQuery } from './staff-account.dto';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService, private readonly staff: StaffAccountsService) {}

  @Get('staff/profiles')
  @RequirePermission('users.create')
  profiles(@Query() query: StaffProfileQuery, @Req() req: AuthRequest) {
    assertCompanyPermission(req.user, 'users.create');
    return this.staff.profiles(query);
  }

  @Post('staff/preview')
  @RequirePermission('users.create')
  preview(@Body() dto: StaffIdentity, @Req() req: AuthRequest) {
    assertCompanyPermission(req.user, 'users.create');
    return this.staff.preview(dto);
  }

  @Post('staff')
  @RequirePermission('users.create')
  staffAccount(@Body() dto: StaffAccountDto, @Req() req: AuthRequest, @Headers('idempotency-key') key = '') {
    assertCompanyPermission(req.user, 'users.create');
    return this.staff.create(dto, req.user.id, key);
  }

  @Get()
  @RequirePermission('users.read')
  list(@Query() query: ListUsersDto) { return this.users.list(query); }

  @Post()
  @RequirePermission('users.create')
  create(@Body() dto: CreateUserDto, @Req() req: AuthRequest, @Headers('idempotency-key') key = '') {
    assertCompanyPermission(req.user, 'users.create');
    return this.users.create(dto, req.user.id, key);
  }

  @Get('employee-profiles')
  @RequirePermission('users.create')
  employeeProfiles(@Query() query: EmployeeProfileQueryDto, @Req() req: AuthRequest) {
    assertCompanyPermission(req.user, 'users.create');
    return this.users.employeeProfiles(query);
  }

  @Post('mobile')
  @RequirePermission('users.create')
  provisionMobile(@Body() dto: ProvisionMobileAccountDto, @Req() req: AuthRequest, @Headers('idempotency-key') key = '') {
    assertCompanyPermission(req.user, 'users.create');
    return this.users.provisionMobile(dto, req.user.id, key);
  }

  @Get(':id')
  @RequirePermission('users.read')
  detail(@Param('id', ParseUUIDPipe) id: string) { return this.users.detail(id); }

  @Patch(':id')
  @RequirePermission('users.create')
  edit(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @Req() req: AuthRequest) { return this.users.edit(id, dto, req.user.id); }

  @Patch(':id/unlock')
  @RequirePermission('users.lock')
  unlock(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AccountVersionDto, @Req() req: AuthRequest) {
    assertCompanyPermission(req.user, 'users.lock');
    return this.users.edit(id, dto, req.user.id, true);
  }

  @Patch(':id/lock')
  @RequirePermission('users.lock')
  lock(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthRequest, @Body() dto: AccountVersionDto) {
    assertCompanyPermission(req.user, 'users.lock');
    return this.users.lock(id, req.user.id, dto.expectedUpdatedAt);
  }
}
