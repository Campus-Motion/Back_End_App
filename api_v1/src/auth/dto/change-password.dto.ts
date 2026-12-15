import {
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PASSWORD_MIN_LENGTH } from './register.dto';
import { KEY_ENVELOPE_MAX_LENGTH } from '../../users/dto/key-envelope.dto';

export class ChangePasswordDto {
  // Only presence: accounts created before the length rule may have a
  // shorter current password.
  @IsString()
  @IsNotEmpty()
  current_password!: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, {
    message: `new_password must be at least ${PASSWORD_MIN_LENGTH} characters`,
  })
  new_password!: string;

  // The health data key re-wrapped with new_password, saved with it.
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(KEY_ENVELOPE_MAX_LENGTH)
  key_envelope?: string;
}
