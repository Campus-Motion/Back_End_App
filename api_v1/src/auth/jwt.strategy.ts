// auth/jwt.strategy.ts
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { Sql } from 'postgres';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(@Inject('AUTH_DB') private readonly sql: Sql) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET, // set this in your .env
    });
  }

  // Whatever you return here gets attached to req.user
  async validate(payload: { sub: number; username: string; role: string }) {
    // A token stops working once the account asked for deletion or is gone.
    const [active] = await this.sql`
      SELECT 1 FROM users
      WHERE id = ${payload.sub} AND deletion_requested_at IS NULL
    `;
    if (!active) throw new UnauthorizedException();
    return { id: payload.sub, username: payload.username, role: payload.role };
  }
}
