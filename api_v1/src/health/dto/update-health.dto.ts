import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class UpdateHealthDto {
  // Plaintext only for client_key_version 1; version 2 keeps it encrypted
  // inside sensitive_data. Weight, height and heart rate are only accepted
  // there.
  @IsDateString()
  @IsOptional()
  born?: string;

  // E2EE fields — always arrive as Base64 ciphertext. client_key_version is
  // required with sensitive_data (checked in HealthService.update).
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  sensitive_data?: string;

  @IsInt()
  @Min(1)
  @IsOptional()
  client_key_version?: number;

  @IsDateString()
  @IsOptional()
  retain_until?: string;

  // Accepted so the app can send its whole record, but ignored: the consent
  // date is fixed when the record is created.
  @IsDateString()
  @IsOptional()
  consent_given_at?: string;
}
