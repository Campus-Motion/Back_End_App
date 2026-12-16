import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class CreateHealthDto {
  // Plaintext only for client_key_version 1; version 2 keeps it encrypted
  // inside sensitive_data.
  @IsDateString()
  @IsOptional()
  born?: string; // YYYY-MM-DD

  @IsString()
  @IsNotEmpty()
  sensitive_data!: string; // Base64 E2EE ciphertext — server never decrypts

  @IsInt()
  @Min(1)
  client_key_version!: number;

  @IsDateString()
  consent_given_at!: string;

  @IsDateString()
  @IsOptional()
  retain_until?: string;
}
