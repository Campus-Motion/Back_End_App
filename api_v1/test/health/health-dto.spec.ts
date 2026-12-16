import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { CreateHealthDto } from '../../src/health/dto/create-health.dto';
import { UpdateHealthDto } from '../../src/health/dto/update-health.dto';

// Same options as the global pipe in main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validate(metatype: ArgumentMetadata['metatype'], value: unknown) {
  return pipe.transform(value, { type: 'body', metatype }) as Promise<unknown>;
}

const validCreate = {
  sensitive_data: 'Y2lwaGVydGV4dA==',
  client_key_version: 2,
  consent_given_at: '2026-12-15T10:00:00Z',
};

describe('CreateHealthDto', () => {
  it('accepts an encrypted record without born', async () => {
    await expect(validate(CreateHealthDto, validCreate)).resolves.toEqual(
      validCreate,
    );
  });

  it('accepts a version 1 record with born', async () => {
    const body = { ...validCreate, client_key_version: 1, born: '2000-01-01' };
    await expect(validate(CreateHealthDto, body)).resolves.toEqual(body);
  });

  it.each([
    ['missing sensitive_data', { ...validCreate, sensitive_data: undefined }],
    ['empty sensitive_data', { ...validCreate, sensitive_data: '' }],
    [
      'missing client_key_version',
      { ...validCreate, client_key_version: undefined },
    ],
    ['client_key_version 0', { ...validCreate, client_key_version: 0 }],
    [
      'missing consent_given_at',
      { ...validCreate, consent_given_at: undefined },
    ],
    ['plaintext weight_kg', { ...validCreate, weight_kg: 70 }],
  ])('rejects %s', async (_case, body) => {
    await expect(validate(CreateHealthDto, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('UpdateHealthDto', () => {
  it('accepts the whole record the app sends, consent date included', async () => {
    const body = {
      ...validCreate,
      retain_until: '2028-12-15',
    };
    await expect(validate(UpdateHealthDto, body)).resolves.toEqual(body);
  });

  it.each([
    ['empty sensitive_data', { sensitive_data: '', client_key_version: 2 }],
    ['client_key_version 0', { client_key_version: 0 }],
    ['plaintext weight_kg', { weight_kg: 70 }],
    ['plaintext height_cm', { height_cm: 180 }],
    ['plaintext heart_rate_bpm', { heart_rate_bpm: 60 }],
  ])('rejects %s', async (_case, body) => {
    await expect(validate(UpdateHealthDto, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
