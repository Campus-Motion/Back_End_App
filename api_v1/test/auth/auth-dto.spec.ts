import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { RegisterDto } from '../../src/auth/dto/register.dto';
import { LoginDto } from '../../src/auth/dto/login.dto';
import { ChangePasswordDto } from '../../src/auth/dto/change-password.dto';
import { UpdateUserDto } from '../../src/users/dto/update-user.dto';

// Same options as the global pipe in main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validate(metatype: ArgumentMetadata['metatype'], value: unknown) {
  return pipe.transform(value, { type: 'body', metatype }) as Promise<unknown>;
}

// Resolves to the messages of the 400 the pipe throws for this body.
async function rejectionMessages(
  metatype: ArgumentMetadata['metatype'],
  body: unknown,
): Promise<string[]> {
  const error: unknown = await validate(metatype, body).catch(
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  const response = (error as BadRequestException).getResponse() as {
    message: string[];
  };
  return response.message;
}

const validRegister = {
  username: 'flavien',
  email: 'flavien@epfl.ch',
  password: 'securepassword123',
};
const validLogin = { email: 'flavien@epfl.ch', password: 'x' };

// The default class-validator message for a value over [max] characters.
function tooLong(field: string, max: number): string {
  return `${field} must be shorter than or equal to ${max} characters`;
}

// A syntactically valid email of exactly [length] characters (196 to 259):
// a 64-character local part and DNS labels of at most 63 characters.
function email(length: number): string {
  const lastLabel = 'd'.repeat(length - 196);
  return `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${lastLabel}.ch`;
}

describe('RegisterDto', () => {
  it('accepts a valid body unchanged', async () => {
    await expect(validate(RegisterDto, validRegister)).resolves.toEqual(
      validRegister,
    );
  });

  it.each([
    ['username', { ...validRegister, username: undefined }, 'username'],
    ['empty username', { ...validRegister, username: '' }, 'username'],
    ['email', { ...validRegister, email: undefined }, 'email'],
    ['invalid email', { ...validRegister, email: 'not-an-email' }, 'email'],
    ['password', { ...validRegister, password: undefined }, 'password'],
    ['7-char password', { ...validRegister, password: '1234567' }, 'password'],
  ])('rejects a missing or invalid %s', async (_case, body, field) => {
    const messages = await rejectionMessages(RegisterDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });

  // Sent by the app since mobile-app-flutter#159 (version '1.0').
  const withTerms = {
    ...validRegister,
    terms_version: '1.0',
    terms_accepted_at: '2026-12-21T10:15:00.000Z',
  };

  it('accepts the Terms fields', async () => {
    await expect(validate(RegisterDto, withTerms)).resolves.toEqual(withTerms);
    await expect(
      validate(RegisterDto, {
        ...validRegister,
        terms_version: 'v'.repeat(20),
      }),
    ).resolves.toBeDefined();
    // Dart's toIso8601String() can carry microseconds.
    await expect(
      validate(RegisterDto, {
        ...withTerms,
        terms_accepted_at: '2026-12-21T10:15:00.123456Z',
      }),
    ).resolves.toBeDefined();
  });

  it.each([
    [
      'a 21-character terms_version',
      { ...withTerms, terms_version: 'v'.repeat(21) },
      tooLong('terms_version', 20),
    ],
    [
      'an empty terms_version',
      { ...withTerms, terms_version: '' },
      'terms_version should not be empty',
    ],
    [
      'a terms_version of only spaces',
      { ...withTerms, terms_version: '   ' },
      'terms_version should not be empty',
    ],
    [
      'an impossible calendar date',
      { ...withTerms, terms_accepted_at: '2026-02-31' },
      'terms_accepted_at must be a valid ISO 8601 date string',
    ],
    [
      'a terms_accepted_at that is not a date',
      { ...withTerms, terms_accepted_at: 'yesterday' },
      'terms_accepted_at must be a valid ISO 8601 date string',
    ],
  ])('rejects %s', async (_case, body, message) => {
    expect(await rejectionMessages(RegisterDto, body)).toContain(message);
  });

  it('accepts an 8-character password', async () => {
    await expect(
      validate(RegisterDto, { ...validRegister, password: '12345678' }),
    ).resolves.toBeDefined();
  });

  it.each([
    ['a 3-character username', { ...validRegister, username: 'abc' }],
    ['a 30-character username', { ...validRegister, username: 'a'.repeat(30) }],
    ['dots and underscores', { ...validRegister, username: 'jean.d_2' }],
    [
      'a 128-character password',
      { ...validRegister, password: 'p'.repeat(128) },
    ],
    ['a 254-character email', { ...validRegister, email: email(254) }],
  ])('accepts %s', async (_case, body) => {
    await expect(validate(RegisterDto, body)).resolves.toBeDefined();
  });

  it.each([
    ['2-char username', { ...validRegister, username: 'ab' }, 'username'],
    [
      '31-char username',
      { ...validRegister, username: 'a'.repeat(31) },
      'username',
    ],
    [
      'username with a space',
      { ...validRegister, username: 'jean d' },
      'username',
    ],
    [
      'username with a symbol',
      { ...validRegister, username: 'jean-d' },
      'username',
    ],
    [
      'username with an accent',
      { ...validRegister, username: 'josé' },
      'username',
    ],
  ])('rejects a %s', async (_case, body, field) => {
    const messages = await rejectionMessages(RegisterDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });

  it.each([
    ['password', { ...validRegister, password: 'p'.repeat(129) }, 128],
    ['email', { ...validRegister, email: email(255) }, 254],
  ])(
    'rejects an oversized %s with the max-length message',
    async (field, body, max) => {
      const messages = await rejectionMessages(RegisterDto, body);
      expect(messages).toContain(tooLong(field, max));
    },
  );
});

describe('LoginDto', () => {
  it('accepts a valid body unchanged', async () => {
    await expect(validate(LoginDto, validLogin)).resolves.toEqual(validLogin);
  });

  it.each([
    ['email', { password: 'x' }],
    ['password', { email: 'flavien@epfl.ch' }],
    ['email', { ...validLogin, email: '' }],
  ])('rejects a missing or empty %s', async (field, body) => {
    const messages = await rejectionMessages(LoginDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });

  it.each([
    ['password', { ...validLogin, password: 'p'.repeat(129) }, 128],
    ['email', { ...validLogin, email: email(255) }, 254],
  ])(
    'rejects an oversized %s with the max-length message',
    async (field, body, max) => {
      const messages = await rejectionMessages(LoginDto, body);
      expect(messages).toContain(tooLong(field, max));
    },
  );

  it.each([
    ['a 128-character password', { ...validLogin, password: 'p'.repeat(128) }],
    ['a 254-character email', { ...validLogin, email: email(254) }],
  ])('accepts %s', async (_case, body) => {
    await expect(validate(LoginDto, body)).resolves.toBeDefined();
  });
});

describe('ChangePasswordDto', () => {
  const valid = { current_password: 'old', new_password: 'newPassword2' };

  it('accepts a short current password and a valid new one', async () => {
    await expect(validate(ChangePasswordDto, valid)).resolves.toEqual(valid);
  });

  it.each([
    ['current_password', { new_password: 'newPassword2' }],
    ['current_password', { ...valid, current_password: '' }],
    ['new_password', { current_password: 'old' }],
    ['new_password', { ...valid, new_password: '' }],
    ['new_password', { ...valid, new_password: '1234567' }],
  ])('rejects a missing, empty or short %s', async (field, body) => {
    const messages = await rejectionMessages(ChangePasswordDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });

  it.each([
    ['current_password', { ...valid, current_password: 'p'.repeat(129) }],
    ['new_password', { ...valid, new_password: 'p'.repeat(129) }],
  ])(
    'rejects an oversized %s with the max-length message',
    async (field, body) => {
      const messages = await rejectionMessages(ChangePasswordDto, body);
      expect(messages).toContain(tooLong(field, 128));
    },
  );

  it('accepts 128-character passwords in both fields', async () => {
    const body = {
      current_password: 'p'.repeat(128),
      new_password: 'q'.repeat(128),
    };
    await expect(validate(ChangePasswordDto, body)).resolves.toEqual(body);
  });
});

describe('UpdateUserDto', () => {
  it.each([
    ['a 254-character email', { email: email(254) }],
    ['a 50-character username', { username: 'a'.repeat(50) }],
    // Legacy usernames pass the DTO; UsersService.updateMe applies the rules
    // only when the username changes.
    ['a username with a space', { username: 'Old Name' }],
    ['a 31-character username', { username: 'a'.repeat(31) }],
  ])('accepts %s', async (_case, body) => {
    await expect(validate(UpdateUserDto, body)).resolves.toEqual(body);
  });

  it.each([
    ['username', { username: 'a'.repeat(51) }, 50],
    ['email', { email: email(255) }, 254],
  ])(
    'rejects an oversized %s with the max-length message',
    async (field, body, max) => {
      const messages = await rejectionMessages(UpdateUserDto, body);
      expect(messages).toContain(tooLong(field, max));
    },
  );
});
