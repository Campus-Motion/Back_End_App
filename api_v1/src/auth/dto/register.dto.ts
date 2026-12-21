import {
  IsEmail,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const EMAIL_MAX_LENGTH = 254;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 30;
export const TERMS_VERSION_MAX_LENGTH = 20;
// Length and characters in one pattern, so a bad username gets one message.
export const USERNAME_PATTERN = new RegExp(
  `^[A-Za-z0-9._]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}$`,
);
export const USERNAME_RULE_MESSAGE = `username must be ${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} characters and use only letters, digits, '.' and '_'`;

export class RegisterDto {
  @IsString()
  @Matches(USERNAME_PATTERN, { message: USERNAME_RULE_MESSAGE })
  username!: string;

  @IsEmail()
  @MaxLength(EMAIL_MAX_LENGTH)
  email!: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, {
    message: `password must be at least ${PASSWORD_MIN_LENGTH} characters`,
  })
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;

  // Terms of Service accepted at sign-up. Optional so that app builds that
  // do not send them keep working; make them required once every released
  // build sends them.
  @IsOptional()
  @IsString()
  @Matches(/\S/, { message: 'terms_version should not be empty' })
  @MaxLength(TERMS_VERSION_MAX_LENGTH)
  terms_version?: string;

  // Validated but not stored: the server records its own time.
  @IsOptional()
  @IsISO8601({ strict: true })
  terms_accepted_at?: string;
}
