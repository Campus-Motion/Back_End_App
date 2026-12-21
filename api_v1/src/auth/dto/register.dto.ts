import { Transform } from 'class-transformer';
import {
  IsEmail,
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
// Length and characters in one pattern, so a bad username gets one message.
export const USERNAME_PATTERN = new RegExp(
  `^[A-Za-z0-9._]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}$`,
);
export const USERNAME_RULE_MESSAGE = `username must be ${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} characters and use only letters, digits, '.' and '_'`;

// Emails are compared without case or surrounding spaces: `Alice@epfl.ch `
// and `alice@epfl.ch` are the same account.
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

// normalizeEmail as a DTO decorator. Runs before validation.
export const NormalizeEmail = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  );

export class RegisterDto {
  @IsString()
  @Matches(USERNAME_PATTERN, { message: USERNAME_RULE_MESSAGE })
  username!: string;

  @NormalizeEmail()
  @IsEmail()
  @MaxLength(EMAIL_MAX_LENGTH)
  email!: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, {
    message: `password must be at least ${PASSWORD_MIN_LENGTH} characters`,
  })
  @MaxLength(PASSWORD_MAX_LENGTH)
  password!: string;
}
