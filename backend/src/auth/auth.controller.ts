import { Body, Controller, Get, Headers, HttpCode, Ip, Post, Req } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthRequest, Public, RequirePermission } from './access';
import { RegisterCustomerDto } from './register-customer.dto';
import { LoginDto } from './login.dto';
import { ChangePasswordDto } from './change-password.dto';
import { DemoLoginDto } from './demo-login.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}
  @Public()
  @Post('register/customer')
  registerCustomer(@Body() body: RegisterCustomerDto, @Ip() ip: string, @Headers('idempotency-key') key?: string) {
    return this.auth.registerCustomer(body, ip, key);
  }
  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() body: LoginDto, @Ip() ip: string) { return this.auth.login(body, ip); }
  @Public()
  @Get('demo-accounts')
  demoAccounts() { return this.auth.demoAccounts(); }
  @Public()
  @Post('demo-login')
  @HttpCode(200)
  demoLogin(@Body() body: DemoLoginDto, @Ip() ip: string) { return this.auth.loginDemo(body.role, ip); }
  @RequirePermission('authenticated')
  @Get('profile')
  profile(@Req() req: AuthRequest) { return this.auth.profile(req.user); }
  @RequirePermission('authenticated')
  @Post('refresh')
  @HttpCode(200)
  refresh(@Req() req: AuthRequest) { return this.auth.refreshSession(req.user); }
  @RequirePermission('authenticated')
  @Post('logout')
  @HttpCode(200)
  logout(@Req() req: AuthRequest) { return this.auth.logout(req.user); }
  @RequirePermission('authenticated')
  @Post('change-password')
  @HttpCode(200)
  changePassword(@Req() req: AuthRequest, @Body() body: ChangePasswordDto) { return this.auth.changePassword(req.user, body); }
}
