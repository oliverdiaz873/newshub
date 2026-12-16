import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { CurrentUser } from './decorators';
import { JwtAuthGuard } from './jwt-auth.guard';
import { CookieCsrfGuard } from './cookie-csrf.guard';
import { DtoPipe } from '../../common/http/validation';
import { refreshTtlMs, type AccessClaims } from './tokens';

const REFRESH_COOKIE = 'nh_refresh';

/**
 * Single source for the refresh-cookie attributes (ADR-010 + Fase 4):
 * HttpOnly, host-only (no Domain attribute), Path scoped to the auth
 * endpoints, Secure only in production so local HTTP dev keeps working.
 * `SameSite=Lax` is deliberate: the production flow is same-origin through
 * the Dashboard proxy. The SAME options build the cookie and clear it, so
 * logout always matches creation exactly.
 */
function refreshCookieOptions(): {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: string;
} {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/v1/auth',
  };
}

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  // Cookie-setting/reading endpoints: CSRF guard requires an allowlisted
  // Origin + custom header (Bearer-mode callers are exempt by design).
  @Post('login')
  @UseGuards(CookieCsrfGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async login(
    @Body(new DtoPipe(LoginDto)) dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.auth.login(dto.email, dto.password);
    res.cookie(REFRESH_COOKIE, session.refreshToken, {
      ...refreshCookieOptions(),
      maxAge: refreshTtlMs(),
    });
    return { accessToken: session.accessToken, user: session.user };
  }

  @Post('refresh')
  @UseGuards(CookieCsrfGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.refresh(req.cookies?.[REFRESH_COOKIE]);
    res.cookie(REFRESH_COOKIE, session.refreshToken, {
      ...refreshCookieOptions(),
      maxAge: refreshTtlMs(),
    });
    return { accessToken: session.accessToken, user: session.user };
  }

  @Post('logout')
  @UseGuards(CookieCsrfGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[REFRESH_COOKIE]);
    // Exactly the creation attributes (minus Max-Age) so browsers match and
    // overwrite the cookie instead of leaving a second one behind.
    res.clearCookie(REFRESH_COOKIE, refreshCookieOptions());
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AccessClaims) {
    return this.auth.me(user.sub);
  }
}
