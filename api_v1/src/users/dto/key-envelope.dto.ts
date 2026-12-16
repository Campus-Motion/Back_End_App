import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** Longest envelope accepted, matching the user_key_envelopes check. */
export const KEY_ENVELOPE_MAX_LENGTH = 2048;

export class KeyEnvelopeDto {
  // The password-wrapped health data key. Opaque: the server never opens it.
  @IsString()
  @IsNotEmpty()
  @MaxLength(KEY_ENVELOPE_MAX_LENGTH)
  key_envelope!: string;
}
