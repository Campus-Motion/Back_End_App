import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { KeyEnvelopeDto } from '../../src/users/dto/key-envelope.dto';

// Same options as the global pipe in main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validate(value: unknown) {
  return pipe.transform(value, {
    type: 'body',
    metatype: KeyEnvelopeDto,
  }) as Promise<unknown>;
}

describe('KeyEnvelopeDto', () => {
  it('accepts an envelope of up to 2048 characters', async () => {
    const body = { key_envelope: 'e'.repeat(2048) };
    await expect(validate(body)).resolves.toEqual(body);
  });

  it.each([
    ['missing', {}],
    ['null', { key_envelope: null }],
    ['empty', { key_envelope: '' }],
    ['2049-character', { key_envelope: 'e'.repeat(2049) }],
    ['non-string', { key_envelope: 42 }],
    ['extra field', { key_envelope: 'e', user_id: 2 }],
  ])('rejects a %s envelope', async (_case, body) => {
    await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
  });
});
