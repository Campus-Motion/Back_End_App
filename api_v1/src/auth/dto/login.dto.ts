import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import {
  EMAIL_MAX_LENGTH,
  NormalizeEmail,
  PASSWORD_MAX_LENGTH,
} from './register.dto';

// Only presence and a maximum length are checked: accounts created before
// RegisterDto existed may have an email or password that the register rules
// would now reject. The maximum stops an oversized password reaching Argon2.
export class LoginDto {
  @NormalizeEmail()
  @IsString()
  @IsNotEmpty()
  @MaxLength(EMAIL_MAX_LENGTH)
  email!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;
}
