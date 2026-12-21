import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';
import { EMAIL_MAX_LENGTH, NormalizeEmail } from '../../auth/dto/register.dto';

export class UpdateUserDto {
  // Hard cap only. The username rules apply in UsersService.updateMe when the
  // username changes, so existing accounts can still save their profile.
  @IsOptional()
  @IsString()
  @MaxLength(50)
  username?: string;

  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(EMAIL_MAX_LENGTH)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  section?: string;
}
